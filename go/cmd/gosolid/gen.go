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

	"github.com/lunarhue/gosolid/go/codegen"
)

// defaultOut is where capabilities.gen.d.ts goes, relative to the working
// directory.
const defaultOut = ".gosolid/capabilities.gen.d.ts"

// genOptions is what gosolid gen runs with. Paths are absolute.
type genOptions struct {
	goDir    string // watched in --watch mode
	pkgDir   string // analyzed
	out      string
	watch    bool
	interval time.Duration
}

func runGen(args []string, stdout, stderr io.Writer) int {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	return gen(ctx, args, stdout, stderr)
}

// gen runs gosolid gen until it finishes or, with --watch, until ctx is
// done.
func gen(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	opts, code := parseGenFlags(args, stderr)
	if code >= 0 {
		return code
	}
	if !opts.watch {
		if err := genOnce(ctx, opts, stdout); err != nil {
			_, _ = fmt.Fprintf(stderr, "gosolid gen: %v\n", err)
			return 1
		}
		return 0
	}
	if err := watchGen(ctx, opts, stdout, stderr); err != nil {
		_, _ = fmt.Fprintf(stderr, "gosolid gen: %v\n", err)
		return 1
	}
	return 0
}

// parseGenFlags reads the flags. It returns an exit code of 0 or more
// when gen should stop, and -1 otherwise.
func parseGenFlags(args []string, stderr io.Writer) (genOptions, int) {
	fset := flag.NewFlagSet("gosolid gen", flag.ContinueOnError)
	fset.SetOutput(stderr)
	dir := fset.String("dir", ".", "Go module directory")
	pkg := fset.String("pkg", ".", "Go package directory, relative to --dir")
	out := fset.String("out", defaultOut, "output .d.ts file")
	watch := fset.Bool("watch", false, "regenerate whenever a .go file under --dir changes, except *_test.go files\nand anything in a folder named .git, node_modules, .gosolid or dist,\neven one the package imports; symlinks aren't followed")
	interval := fset.Duration("interval", 300*time.Millisecond, "how often --watch polls for changes")
	fset.Usage = func() {
		_, _ = fmt.Fprintln(stderr, "Usage: gosolid gen [flags]\n\nWrite capabilities.gen.d.ts from the Go package's registrations.\n\nFlags:")
		fset.PrintDefaults()
	}
	if err := fset.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return genOptions{}, 0
		}
		return genOptions{}, 2
	}
	if fset.NArg() > 0 {
		_, _ = fmt.Fprintf(stderr, "gosolid gen: unexpected argument %q\n", fset.Arg(0))
		fset.Usage()
		return genOptions{}, 2
	}
	if *interval <= 0 {
		_, _ = fmt.Fprintln(stderr, "gosolid gen: --interval must be positive")
		return genOptions{}, 2
	}
	if strings.Contains(*pkg, "...") {
		_, _ = fmt.Fprintf(stderr, "gosolid gen: package %q must be one directory, not a pattern\n", *pkg)
		return genOptions{}, 2
	}
	wd, err := os.Getwd()
	if err != nil {
		_, _ = fmt.Fprintf(stderr, "gosolid gen: %v\n", err)
		return genOptions{}, 1
	}
	goDir := absAgainst(wd, *dir)
	return genOptions{
		goDir:    goDir,
		pkgDir:   absAgainst(goDir, *pkg),
		out:      absAgainst(wd, *out),
		watch:    *watch,
		interval: *interval,
	}, -1
}

// absAgainst joins p to base unless p is absolute.
func absAgainst(base, p string) string {
	p = filepath.FromSlash(p)
	if filepath.IsAbs(p) {
		return filepath.Clean(p)
	}
	return filepath.Join(base, p)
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

// watchGen generates once, then again after every change to the
// package's .go files once they have been quiet for one interval. A failed
// generation is reported and watching goes on. It returns nil when ctx is
// done.
func watchGen(ctx context.Context, opts genOptions, stdout, stderr io.Writer) error {
	prev, err := scanSources(opts.goDir)
	if err != nil {
		return err
	}
	regen := func() {
		if err := genOnce(ctx, opts, stdout); err != nil && ctx.Err() == nil {
			_, _ = fmt.Fprintf(stderr, "gosolid gen: %v\n", err)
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
		cur, err := scanSources(opts.goDir)
		if err != nil {
			if msg := err.Error(); msg != lastErr {
				_, _ = fmt.Fprintf(stderr, "gosolid gen: %v\n", err)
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

// skipDirs are directories the watcher never enters. The --watch help,
// README.md and docs/SPEC.md list them.
var skipDirs = map[string]bool{".git": true, "node_modules": true, ".gosolid": true, "dist": true}

// scanSources stats every .go file under root other than tests. It skips
// skipDirs.
func scanSources(root string) (map[string]fileStamp, error) {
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
		name := d.Name()
		if !strings.HasSuffix(name, ".go") || strings.HasSuffix(name, "_test.go") {
			return nil
		}
		// A file removed since the walk listed it is skipped.
		if info, err := d.Info(); err == nil {
			rel, _ := filepath.Rel(root, p) // p is under root
			files[filepath.ToSlash(rel)] = fileStamp{info.Size(), info.ModTime().UnixNano()}
		}
		return nil
	})
	return files, err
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
