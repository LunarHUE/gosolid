package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"syscall"
	"time"
)

// defaultViteCmd starts the web package's own Vite directly rather than
// through its dev script, which is often solidgo dev itself. dev appends
// the host and port flags.
const defaultViteCmd = "bunx vite"

// stopTimeout is how long a child gets to exit after SIGTERM before it is
// killed.
const stopTimeout = 5 * time.Second

// devOptions is what solidgo dev runs with once flags and solidgo.yaml
// are merged.
type devOptions struct {
	cfg          Config
	frontendOnly bool
	viteCmd      []string
	goArgs       []string // go.args, then the arguments after --
	interval     time.Duration
}

// devEnv is what dev runs things with. Tests replace all of it.
type devEnv struct {
	runner runner
	gen    func(ctx context.Context, opts genOptions, stdout io.Writer) error
	// watch calls onChange once it has its first view of the Go sources,
	// then again after every change, until ctx is done.
	watch          func(ctx context.Context, opts *devOptions, onChange func()) error
	stopTimeout    time.Duration
	stdout, stderr io.Writer
}

func defaultDevEnv(stdout, stderr io.Writer) devEnv {
	return devEnv{
		runner: execRunner{stdout: stdout, stderr: stderr},
		gen:    genOnce,
		watch: func(ctx context.Context, opts *devOptions, onChange func()) error {
			w := sourceWatcher{
				root:     opts.cfg.Go.Dir,
				globs:    opts.cfg.Go.Watch,
				skip:     opts.cfg.Codegen.Out,
				interval: opts.interval,
				prefix:   "solidgo dev",
				stderr:   stderr,
			}
			return w.run(ctx, onChange)
		},
		stopTimeout: stopTimeout,
		stdout:      stdout,
		stderr:      stderr,
	}
}

func runDev(args []string, stdout, stderr io.Writer) int {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	return dev(ctx, args, defaultDevEnv(stdout, stderr))
}

// dev runs solidgo dev until ctx is done or Vite exits.
func dev(ctx context.Context, args []string, env devEnv) int {
	opts, code := parseDevFlags(args, env.stderr)
	if code >= 0 {
		return code
	}
	if err := superviseDev(ctx, &opts, env); err != nil {
		_, _ = fmt.Fprintf(env.stderr, "solidgo dev: %v\n", err)
		return 1
	}
	return 0
}

// parseDevFlags merges the flags with solidgo.yaml. It returns an exit
// code of 0 or more when dev should stop, and -1 otherwise.
func parseDevFlags(args []string, stderr io.Writer) (devOptions, int) {
	var extra []string
	if i := slices.Index(args, "--"); i >= 0 {
		args, extra = args[:i], args[i+1:]
	}
	fset := flag.NewFlagSet("solidgo dev", flag.ContinueOnError)
	fset.SetOutput(stderr)
	var o configOverrides
	o.register(fset, true)
	vitePort := fset.Int("vite-port", 0, "Vite dev server port (overrides web.vite_port)")
	viteCmd := fset.String("vite-cmd", defaultViteCmd, "command that starts Vite, run in the web directory;\nsolidgo appends --host 127.0.0.1 --port <port> --strictPort.\nDon't point it at a script that runs solidgo dev")
	frontendOnly := fset.Bool("frontend-only", false, "run Vite only, for a Go server you start yourself")
	interval := fset.Duration("interval", 300*time.Millisecond, "how often to poll the Go sources for changes")
	fset.Usage = func() {
		_, _ = fmt.Fprintln(stderr, "Usage: solidgo dev [flags] [-- server args]\n\n"+
			"Run Vite and the Go server, and rebuild and restart the server when a\n"+
			".go file changes. Arguments after -- go to the server, after go.args.\n\nFlags:")
		fset.PrintDefaults()
	}
	if code := parseFlags(fset, args); code >= 0 {
		return devOptions{}, code
	}
	usageErr := func(format string, a ...any) (devOptions, int) {
		_, _ = fmt.Fprintf(stderr, "solidgo dev: "+format+"\n", a...)
		return devOptions{}, 2
	}
	if fset.NArg() > 0 {
		return usageErr("unexpected argument %q (put server arguments after --)", fset.Arg(0))
	}
	if *interval <= 0 {
		return usageErr("--interval must be positive")
	}
	if *vitePort < 0 || *vitePort > 65535 {
		return usageErr("--vite-port must be a port number from 1 to 65535")
	}
	vite := strings.Fields(*viteCmd)
	if len(vite) == 0 {
		return usageErr("--vite-cmd is empty")
	}
	cfg, code := o.load("solidgo dev", stderr)
	if code >= 0 {
		return devOptions{}, code
	}
	if *vitePort != 0 {
		cfg.Web.VitePort = *vitePort
	}
	return devOptions{
		cfg:          cfg,
		frontendOnly: *frontendOnly,
		viteCmd:      vite,
		goArgs:       append(slices.Clone(cfg.Go.Args), extra...),
		interval:     *interval,
	}, -1
}

// devURL is the Vite address the Go server proxies to.
func (o *devOptions) devURL() string {
	return "http://127.0.0.1:" + strconv.Itoa(o.cfg.Web.VitePort)
}

func (o *devOptions) viteSpec() procSpec {
	args := append(slices.Clone(o.viteCmd[1:]), "--host", "127.0.0.1", "--port", strconv.Itoa(o.cfg.Web.VitePort), "--strictPort")
	return procSpec{name: o.viteCmd[0], args: args, dir: o.cfg.Web.Dir}
}

// serverBinary is where dev builds the Go server.
func (o *devOptions) serverBinary() string {
	return filepath.Join(o.cfg.Go.Dir, ".solidgo", "tmp", "server"+exeSuffix())
}

func (o *devOptions) buildSpec() procSpec {
	return procSpec{
		name: "go",
		args: []string{"build", "-o", o.serverBinary(), goBuildTarget(&o.cfg)},
		dir:  o.cfg.Go.Dir,
	}
}

func (o *devOptions) serverSpec() procSpec {
	return procSpec{
		name: o.serverBinary(),
		args: slices.Clone(o.goArgs),
		dir:  o.cfg.Go.Dir,
		env:  []string{"SOLIDGO_DEV=" + o.devURL()},
	}
}

func exeSuffix() string {
	if runtime.GOOS == "windows" {
		return ".exe"
	}
	return ""
}

// superviseDev starts Vite and, unless frontendOnly, keeps a freshly built
// Go server running beside it. It returns nil once ctx is done, and an
// error if Vite exits first. Every child is stopped before it returns.
func superviseDev(ctx context.Context, opts *devOptions, env devEnv) error {
	vite, err := env.runner.Start(opts.viteSpec())
	if err != nil {
		return fmt.Errorf("start vite: %w", err)
	}
	defer vite.Stop(env.stopTimeout)
	// Vite has no page of its own to serve: the app is the Go server, which
	// proxies Vite's paths. Say so, since the Vite URL is the one printed.
	env.logf("vite on %s, behind the Go server; open the Go server's address, not this one", opts.devURL())

	if opts.frontendOnly {
		env.logf("frontend only: start your Go server with SOLIDGO_DEV=%s", opts.devURL())
		select {
		case <-ctx.Done():
			return nil
		case <-vite.Done():
			return viteExited(vite)
		}
	}

	watchCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	go func() {
		select {
		case <-vite.Done():
			cancel()
		case <-watchCtx.Done():
		}
	}()

	s := &supervisor{opts: opts, env: env}
	defer s.stopServer()
	if err := env.watch(watchCtx, opts, func() { s.rebuild(watchCtx) }); err != nil {
		return fmt.Errorf("watch %s: %w", display(opts.cfg.Go.Dir), err)
	}
	if ctx.Err() == nil {
		select {
		case <-vite.Done():
			return viteExited(vite)
		default:
		}
	}
	return nil
}

func viteExited(vite process) error {
	if err := vite.Err(); err != nil {
		return fmt.Errorf("vite exited: %w", err)
	}
	return errors.New("vite exited")
}

func (e *devEnv) logf(format string, a ...any) {
	_, _ = fmt.Fprintf(e.stderr, "solidgo dev: "+format+"\n", a...)
}

// supervisor owns the running Go server. Only the watch goroutine calls
// its methods.
type supervisor struct {
	opts   *devOptions
	env    devEnv
	server process
	// stopping is set before the supervisor stops server, so the exit is
	// not reported as a crash.
	stopping *atomic.Bool
}

// rebuild regenerates capabilities.gen.ts, builds the server and swaps
// the running server for the new one. When a step fails it reports the
// error and leaves the old server running.
func (s *supervisor) rebuild(ctx context.Context) {
	if err := s.env.gen(ctx, genOptionsFor(&s.opts.cfg), s.env.stdout); err != nil {
		s.fail(ctx, "gen", err)
		return
	}
	bin := s.opts.serverBinary()
	if err := os.MkdirAll(filepath.Dir(bin), 0o755); err != nil {
		s.fail(ctx, "build", err)
		return
	}
	if err := s.env.runner.Run(ctx, s.opts.buildSpec()); err != nil {
		s.fail(ctx, "build", err)
		return
	}
	if ctx.Err() != nil {
		return
	}
	s.stopServer()
	p, err := s.env.runner.Start(s.opts.serverSpec())
	if err != nil {
		s.fail(ctx, "start server", err)
		return
	}
	stopping := new(atomic.Bool)
	s.server, s.stopping = p, stopping
	s.env.logf("started %s", strings.Join(append([]string{display(bin)}, s.opts.goArgs...), " "))
	go func() {
		<-p.Done()
		if !stopping.Load() {
			s.env.logf("server exited (%v); waiting for a change", exitStatus(p.Err()))
		}
	}()
}

func (s *supervisor) fail(ctx context.Context, step string, err error) {
	if ctx.Err() != nil {
		return
	}
	s.env.logf("%s failed: %s", step, strings.TrimSpace(err.Error()))
	if s.server != nil {
		s.env.logf("the previous server keeps running until the next change")
		return
	}
	s.env.logf("waiting for a change")
}

func (s *supervisor) stopServer() {
	if s.server == nil {
		return
	}
	s.stopping.Store(true)
	s.server.Stop(s.env.stopTimeout)
	s.server, s.stopping = nil, nil
}

func exitStatus(err error) string {
	if err == nil {
		return "exit status 0"
	}
	return err.Error()
}
