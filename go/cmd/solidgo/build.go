package main

import (
	"context"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
)

// buildOptions is what solidgo build runs with once flags and
// solidgo.yaml are merged.
type buildOptions struct {
	cfg     Config
	out     string // the Go binary, absolute
	skipGen bool
	skipWeb bool
}

// buildEnv is what build runs things with. Tests replace it.
type buildEnv struct {
	runner         runner
	gen            func(ctx context.Context, opts genOptions, stdout io.Writer) error
	stdout, stderr io.Writer
}

func runBuild(args []string, stdout, stderr io.Writer) int {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	env := buildEnv{runner: execRunner{stdout: stdout, stderr: stderr}, gen: genOnce, stdout: stdout, stderr: stderr}
	return build(ctx, args, env)
}

func build(ctx context.Context, args []string, env buildEnv) int {
	opts, code := parseBuildFlags(args, env.stderr)
	if code >= 0 {
		return code
	}
	if err := buildApp(ctx, &opts, env); err != nil {
		_, _ = fmt.Fprintf(env.stderr, "solidgo build: %v\n", err)
		return 1
	}
	return 0
}

// parseBuildFlags merges the flags with solidgo.yaml. It returns an exit
// code of 0 or more when build should stop, and -1 otherwise.
func parseBuildFlags(args []string, stderr io.Writer) (buildOptions, int) {
	fset := flag.NewFlagSet("solidgo build", flag.ContinueOnError)
	fset.SetOutput(stderr)
	var o configOverrides
	o.register(fset, false)
	out := fset.String("out", "", "path of the Go binary (default: <go.dir>/bin/server)")
	skipGen := fset.Bool("skip-gen", false, "don't regenerate capabilities.gen.ts")
	skipWeb := fset.Bool("skip-web", false, "don't run the frontend build (bun run build)")
	fset.Usage = func() {
		_, _ = fmt.Fprintln(stderr, "Usage: solidgo build [flags]\n\n"+
			"Write capabilities.gen.ts, build the frontend with bun run build, then\n"+
			"compile the Go binary.\n\nFlags:")
		fset.PrintDefaults()
	}
	if code := parseFlags(fset, args); code >= 0 {
		return buildOptions{}, code
	}
	if fset.NArg() > 0 {
		_, _ = fmt.Fprintf(stderr, "solidgo build: unexpected argument %q\n", fset.Arg(0))
		fset.Usage()
		return buildOptions{}, 2
	}
	cfg, code := o.load("solidgo build", stderr)
	if code >= 0 {
		return buildOptions{}, code
	}
	bin := filepath.Join(cfg.Go.Dir, "bin", "server"+exeSuffix())
	if *out != "" {
		wd, err := os.Getwd()
		if err != nil {
			_, _ = fmt.Fprintf(stderr, "solidgo build: %v\n", err)
			return buildOptions{}, 1
		}
		bin = absAgainst(wd, *out)
	}
	return buildOptions{cfg: cfg, out: bin, skipGen: *skipGen, skipWeb: *skipWeb}, -1
}

// buildApp runs codegen, the frontend build and the Go build, in that
// order, and stops at the first failure.
func buildApp(ctx context.Context, opts *buildOptions, env buildEnv) error {
	// Each step can take a while on a cold cache (the first go build
	// compiles quickjs-ng's C), so say what is running.
	step := func(what string) { _, _ = fmt.Fprintf(env.stderr, "solidgo build: %s\n", what) }
	if !opts.skipGen {
		step("gen")
		if err := env.gen(ctx, genOptionsFor(&opts.cfg), env.stdout); err != nil {
			return fmt.Errorf("gen: %w", err)
		}
	}
	if !opts.skipWeb {
		web := procSpec{name: "bun", args: []string{"run", "build"}, dir: opts.cfg.Web.Dir}
		step(web.String())
		if err := env.runner.Run(ctx, web); err != nil {
			return fmt.Errorf("%s in %s: %w", web, display(web.dir), err)
		}
	}
	if err := os.MkdirAll(filepath.Dir(opts.out), 0o755); err != nil {
		return err
	}
	goBuild := procSpec{
		name: "go",
		args: []string{"build", "-o", opts.out, goBuildTarget(&opts.cfg)},
		dir:  opts.cfg.Go.Dir,
	}
	step(goBuild.String())
	if err := env.runner.Run(ctx, goBuild); err != nil {
		return fmt.Errorf("go build: %w", err)
	}
	_, _ = fmt.Fprintf(env.stdout, "built %s\n", display(opts.out))
	return nil
}
