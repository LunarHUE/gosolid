package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"maps"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/lunarhue/solidgo/go/codegen"
)

// genOptions is what solidgo gen runs with once flags and solidgo.yaml are
// merged. Paths are absolute.
type genOptions struct {
	goDir    string // watched in --watch mode
	pkgDir   string // analyzed
	out      string
	globs    []string // extra watch globs, relative to goDir
	watch    bool
	interval time.Duration
}

func runGen(args []string, stdout, stderr io.Writer) int {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	return gen(ctx, args, stdout, stderr)
}

// gen runs solidgo gen until it finishes or, with --watch, until ctx is
// done.
func gen(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	opts, code := parseGenFlags(args, stderr)
	if code >= 0 {
		return code
	}
	if !opts.watch {
		if err := genOnce(ctx, opts, stdout); err != nil {
			_, _ = fmt.Fprintf(stderr, "solidgo gen: %v\n", err)
			return 1
		}
		return 0
	}
	if err := watchGen(ctx, opts, stdout, stderr); err != nil {
		_, _ = fmt.Fprintf(stderr, "solidgo gen: %v\n", err)
		return 1
	}
	return 0
}

// parseGenFlags merges the flags with solidgo.yaml. It returns an exit
// code of 0 or more when gen should stop, and -1 otherwise.
func parseGenFlags(args []string, stderr io.Writer) (genOptions, int) {
	fset := flag.NewFlagSet("solidgo gen", flag.ContinueOnError)
	fset.SetOutput(stderr)
	configPath := fset.String("config", "", "path to solidgo.yaml (default: ./"+ConfigFile+" if it exists)")
	dir := fset.String("dir", "", "Go module directory (overrides go.dir)")
	pkg := fset.String("pkg", "", "Go package directory, relative to the module directory (overrides go.pkg)")
	out := fset.String("out", "", "output .ts file (overrides codegen.out)")
	watch := fset.Bool("watch", false, "regenerate whenever a .go file changes")
	interval := fset.Duration("interval", 300*time.Millisecond, "how often --watch polls for changes")
	fset.Usage = func() {
		_, _ = fmt.Fprintln(stderr, "Usage: solidgo gen [flags]\n\nWrite capabilities.gen.ts from the Go package's registrations.\n\nFlags:")
		fset.PrintDefaults()
	}
	if err := fset.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return genOptions{}, 0
		}
		return genOptions{}, 2
	}
	if fset.NArg() > 0 {
		_, _ = fmt.Fprintf(stderr, "solidgo gen: unexpected argument %q\n", fset.Arg(0))
		fset.Usage()
		return genOptions{}, 2
	}
	if *interval <= 0 {
		_, _ = fmt.Fprintln(stderr, "solidgo gen: --interval must be positive")
		return genOptions{}, 2
	}

	cfg, err := loadConfigOrDefault(*configPath)
	if err != nil {
		_, _ = fmt.Fprintf(stderr, "solidgo gen: %v\n", err)
		return genOptions{}, 1
	}
	wd, err := os.Getwd()
	if err != nil {
		_, _ = fmt.Fprintf(stderr, "solidgo gen: %v\n", err)
		return genOptions{}, 1
	}
	if *dir != "" {
		cfg.Go.Dir = absAgainst(wd, *dir)
	}
	if *pkg != "" {
		cfg.Go.Pkg = *pkg
	}
	if *out != "" {
		cfg.Codegen.Out = absAgainst(wd, *out)
	}
	if strings.Contains(cfg.Go.Pkg, "...") {
		_, _ = fmt.Fprintf(stderr, "solidgo gen: package %q must be one directory, not a pattern\n", cfg.Go.Pkg)
		return genOptions{}, 2
	}
	return genOptions{
		goDir:    cfg.Go.Dir,
		pkgDir:   cfg.PkgDir(),
		out:      cfg.Codegen.Out,
		globs:    cfg.Go.Watch,
		watch:    *watch,
		interval: *interval,
	}, -1
}

// genOnce analyzes the package and writes the output file if its content
// changed.
func genOnce(ctx context.Context, opts genOptions, stdout io.Writer) error {
	schema, err := codegen.AnalyzeDirContext(ctx, opts.pkgDir)
	if err != nil {
		return fmt.Errorf("analyze %s: %w", display(opts.pkgDir), err)
	}
	changed, err := codegen.WriteFileIfChanged(opts.out, codegen.EmitSchema(schema))
	if err != nil {
		return fmt.Errorf("write %s: %w", display(opts.out), err)
	}
	verb := "unchanged"
	if changed {
		verb = "wrote"
	}
	_, _ = fmt.Fprintf(stdout, "%s %s\n", verb, display(opts.out))
	return nil
}

// watchGen generates once, then polls goDir every interval and generates
// again after a change once the files have been quiet for one interval.
// A failed generation is reported and watching goes on. It returns nil
// when ctx is done.
func watchGen(ctx context.Context, opts genOptions, stdout, stderr io.Writer) error {
	prev, err := scanSources(opts.goDir, opts.globs, opts.out)
	if err != nil {
		return err
	}
	regen := func() {
		if err := genOnce(ctx, opts, stdout); err != nil && ctx.Err() == nil {
			_, _ = fmt.Fprintf(stderr, "solidgo gen: %v\n", err)
		}
	}
	regen()

	ticker := time.NewTicker(opts.interval)
	defer ticker.Stop()
	pending := false
	lastErr := ""
	for {
		select {
		case <-ctx.Done():
			return nil
		case <-ticker.C:
		}
		cur, err := scanSources(opts.goDir, opts.globs, opts.out)
		if err != nil {
			if msg := err.Error(); msg != lastErr {
				_, _ = fmt.Fprintf(stderr, "solidgo gen: %v\n", err)
				lastErr = msg
			}
			continue
		}
		lastErr = ""
		if !maps.Equal(cur, prev) {
			prev = cur
			pending = true
			continue
		}
		if pending {
			pending = false
			regen()
		}
	}
}

// fileStamp is what a change to a watched file changes.
type fileStamp struct {
	size    int64
	modTime int64
}

// skipDirs are directories the watcher never enters.
var skipDirs = map[string]bool{".git": true, "node_modules": true, ".solidgo": true, "dist": true}

// scanSources stats every watched file under root: .go files other than
// tests, plus files matching globs. It skips skipDirs and the output file.
func scanSources(root string, globs []string, out string) (map[string]fileStamp, error) {
	files := map[string]fileStamp{}
	err := filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			if p == root {
				return err
			}
			return nil // a file removed mid-walk is picked up next scan
		}
		if d.IsDir() {
			if p != root && skipDirs[d.Name()] {
				return filepath.SkipDir
			}
			return nil
		}
		if p == out {
			return nil
		}
		rel, _ := filepath.Rel(root, p) // p is under root
		rel = filepath.ToSlash(rel)
		if !watched(rel, globs) {
			return nil
		}
		// A file removed since the walk listed it is skipped.
		if info, err := d.Info(); err == nil {
			files[rel] = fileStamp{info.Size(), info.ModTime().UnixNano()}
		}
		return nil
	})
	return files, err
}

func watched(rel string, globs []string) bool {
	if strings.HasSuffix(rel, ".go") && !strings.HasSuffix(rel, "_test.go") {
		return true
	}
	for _, g := range globs {
		if matchGlob(g, rel) {
			return true
		}
	}
	return false
}

// display shortens p to a path relative to the working directory when p
// is inside it.
func display(p string) string {
	wd, err := os.Getwd()
	if err != nil {
		return p
	}
	rel, err := filepath.Rel(wd, p)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return p
	}
	return rel
}
