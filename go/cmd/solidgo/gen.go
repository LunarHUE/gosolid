package main

import (
	"context"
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
	var o configOverrides
	o.register(fset, true)
	watch := fset.Bool("watch", false, "regenerate whenever a .go file changes")
	interval := fset.Duration("interval", 300*time.Millisecond, "how often --watch polls for changes")
	fset.Usage = func() {
		_, _ = fmt.Fprintln(stderr, "Usage: solidgo gen [flags]\n\nWrite capabilities.gen.ts from the Go package's registrations.\n\nFlags:")
		fset.PrintDefaults()
	}
	if code := parseFlags(fset, args); code >= 0 {
		return genOptions{}, code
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
	cfg, code := o.load("solidgo gen", stderr)
	if code >= 0 {
		return genOptions{}, code
	}
	opts := genOptionsFor(&cfg)
	opts.watch = *watch
	opts.interval = *interval
	return opts, -1
}

// genOptionsFor returns the options for one generation from cfg.
func genOptionsFor(cfg *Config) genOptions {
	return genOptions{
		goDir:  cfg.Go.Dir,
		pkgDir: cfg.PkgDir(),
		out:    cfg.Codegen.Out,
		globs:  cfg.Go.Watch,
	}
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

// watchGen generates once, then again after every change to the watched
// files. A failed generation is reported and watching goes on. It returns
// nil when ctx is done.
func watchGen(ctx context.Context, opts genOptions, stdout, stderr io.Writer) error {
	w := sourceWatcher{
		root:     opts.goDir,
		globs:    opts.globs,
		skip:     opts.out,
		interval: opts.interval,
		prefix:   "solidgo gen",
		stderr:   stderr,
	}
	return w.run(ctx, func() {
		if err := genOnce(ctx, opts, stdout); err != nil && ctx.Err() == nil {
			_, _ = fmt.Fprintf(stderr, "solidgo gen: %v\n", err)
		}
	})
}

// sourceWatcher polls the watched files under root: .go files other than
// tests, plus files matching globs.
type sourceWatcher struct {
	root     string
	globs    []string // relative to root
	skip     string   // the generated file, whose writes are not changes
	interval time.Duration
	prefix   string // starts scan error messages
	stderr   io.Writer
}

// run takes a first scan and calls onChange. After that it polls every
// interval and calls onChange again after a change once the files have
// been quiet for one interval. It returns nil when ctx is done.
func (w sourceWatcher) run(ctx context.Context, onChange func()) error {
	prev, err := scanSources(w.root, w.globs, w.skip)
	if err != nil {
		return err
	}
	onChange()

	ticker := time.NewTicker(w.interval)
	defer ticker.Stop()
	pending := false
	lastErr := ""
	for {
		select {
		case <-ctx.Done():
			return nil
		case <-ticker.C:
		}
		cur, err := scanSources(w.root, w.globs, w.skip)
		if err != nil {
			if msg := err.Error(); msg != lastErr {
				_, _ = fmt.Fprintf(w.stderr, "%s: %v\n", w.prefix, err)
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
			onChange()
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
