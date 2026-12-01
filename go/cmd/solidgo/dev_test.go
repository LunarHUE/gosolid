package main

import (
	"bytes"
	"context"
	"errors"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"
)

// devHarness runs dev with a fake runner, gen and watcher. Each value
// sent on changes is one change to the Go sources; handled receives once
// dev has dealt with the first scan and with each change.
type devHarness struct {
	t       *testing.T
	dir     string
	runner  *fakeRunner
	stderr  *syncBuffer
	changes chan struct{}
	handled chan struct{}
	genErr  func() error
	watched bool
	done    chan int
	cancel  context.CancelFunc
}

func newDevHarness(t *testing.T) *devHarness {
	dir := t.TempDir()
	return &devHarness{
		t:       t,
		dir:     dir,
		runner:  &fakeRunner{replace: []string{filepath.Join(dir, ".solidgo", "tmp", "server"+exeSuffix()), "$BIN"}},
		stderr:  &syncBuffer{},
		changes: make(chan struct{}),
		handled: make(chan struct{}, 16),
		done:    make(chan int, 1),
	}
}

func (h *devHarness) start(args ...string) {
	env := devEnv{
		runner: h.runner,
		gen:    h.runner.gen(func() error { return h.genError() }),
		watch: func(ctx context.Context, _ *devOptions, onChange func()) error {
			h.watched = true
			onChange()
			h.handled <- struct{}{}
			for {
				select {
				case <-ctx.Done():
					return nil
				case <-h.changes:
					onChange()
					h.handled <- struct{}{}
				}
			}
		},
		stopTimeout: time.Second,
		stdout:      &syncBuffer{},
		stderr:      h.stderr,
	}
	ctx, cancel := context.WithCancel(h.t.Context())
	h.cancel = cancel
	h.t.Cleanup(cancel)
	go func() { h.done <- dev(ctx, args, env) }()
}

func (h *devHarness) genError() error {
	if h.genErr != nil {
		return h.genErr()
	}
	return nil
}

func (h *devHarness) wait(what string) {
	h.t.Helper()
	select {
	case <-h.handled:
	case code := <-h.done:
		h.t.Fatalf("dev exited with %d while waiting for %s; stderr:\n%s", code, what, h.stderr.String())
	case <-time.After(10 * time.Second):
		h.t.Fatalf("timed out waiting for %s", what)
	}
}

func (h *devHarness) change() {
	h.t.Helper()
	h.changes <- struct{}{}
	h.wait("a change")
}

// stop cancels dev and returns its exit code.
func (h *devHarness) stop() int {
	h.t.Helper()
	h.cancel()
	return h.exitCode()
}

func (h *devHarness) exitCode() int {
	h.t.Helper()
	select {
	case code := <-h.done:
		return code
	case <-time.After(10 * time.Second):
		h.t.Fatal("dev did not exit")
		return -1
	}
}

func (h *devHarness) wantLog(want ...string) {
	h.t.Helper()
	if got := h.runner.log(); !reflect.DeepEqual(got, want) {
		h.t.Errorf("log:\n  %s\nwant:\n  %s", strings.Join(got, "\n  "), strings.Join(want, "\n  "))
	}
}

const (
	viteStart  = "start bun run dev -- --host 127.0.0.1 --port 5199 --strictPort"
	goBuild    = "run go build -o $BIN ./cmd/api"
	startSrv   = "start $BIN --addr :8080 --verbose"
	stopServer = "stop $BIN"
)

func (h *devHarness) config() string {
	config := filepath.Join(h.dir, "solidgo.yaml")
	writeFile(h.t, config, "go:\n  pkg: ./cmd/api\n  args: [\"--addr\", \":8080\"]\nweb:\n  dir: web\n  vite_port: 5199\n")
	return config
}

func TestDevLifecycle(t *testing.T) {
	h := newDevHarness(t)
	h.start("--config", h.config(), "--", "--verbose")
	h.wait("the first build")
	h.wantLog(viteStart, "gen", goBuild, startSrv)

	procs := h.runner.started()
	vite, server := procs[0], procs[1]
	if vite.spec.dir != filepath.Join(h.dir, "web") {
		t.Errorf("vite runs in %s", vite.spec.dir)
	}
	if server.spec.dir != h.dir {
		t.Errorf("server runs in %s, want %s", server.spec.dir, h.dir)
	}
	if !slices.Contains(server.spec.env, "SOLIDGO_DEV=http://127.0.0.1:5199") {
		t.Errorf("server env = %q, want SOLIDGO_DEV", server.spec.env)
	}

	h.change()
	h.wantLog(viteStart, "gen", goBuild, startSrv,
		"gen", goBuild, stopServer, startSrv)
	if !server.stopped() {
		t.Error("the first server is still running after the restart")
	}

	if code := h.stop(); code != 0 {
		t.Errorf("exit code %d, stderr:\n%s", code, h.stderr.String())
	}
	h.wantLog(viteStart, "gen", goBuild, startSrv,
		"gen", goBuild, stopServer, startSrv,
		stopServer, "stop bun")
	for _, p := range h.runner.started() {
		if !p.stopped() {
			t.Errorf("%s still running after shutdown", p.spec)
		}
	}
	if s := h.stderr.String(); strings.Contains(s, "failed") || strings.Contains(s, "exited") {
		t.Errorf("stderr = %q", s)
	}
}

func TestDevBuildFailureRecovers(t *testing.T) {
	h := newDevHarness(t)
	builds := 0
	h.runner.runErr = func(procSpec) error {
		builds++
		if builds == 2 {
			return errors.New("exit status 1")
		}
		return nil
	}
	h.start("--config", h.config(), "--", "--verbose")
	h.wait("the first build")

	h.change()
	h.wantLog(viteStart, "gen", goBuild, startSrv, "gen", goBuild)
	if s := h.stderr.String(); !strings.Contains(s, "build failed: exit status 1\nsolidgo dev: the previous server keeps running") {
		t.Errorf("stderr = %q, want the build failure", s)
	}
	if h.runner.started()[1].stopped() {
		t.Error("a failed build stopped the running server")
	}

	h.change()
	h.wantLog(viteStart, "gen", goBuild, startSrv, "gen", goBuild,
		"gen", goBuild, stopServer, startSrv)
	if code := h.stop(); code != 0 {
		t.Errorf("exit code %d", code)
	}
}

func TestDevGenFailureRecovers(t *testing.T) {
	h := newDevHarness(t)
	gens := 0
	h.genErr = func() error {
		gens++
		if gens == 1 {
			return errors.New("analyze cmd/api: syntax error")
		}
		return nil
	}
	h.start("--config", h.config(), "--", "--verbose")
	h.wait("the first build")
	h.wantLog(viteStart, "gen")
	if s := h.stderr.String(); !strings.Contains(s, "gen failed: analyze cmd/api: syntax error\nsolidgo dev: waiting for a change") {
		t.Errorf("stderr = %q, want the gen failure", s)
	}

	h.change()
	h.wantLog(viteStart, "gen", "gen", goBuild, startSrv)
	if code := h.stop(); code != 0 {
		t.Errorf("exit code %d", code)
	}
}

func TestDevServerCrash(t *testing.T) {
	h := newDevHarness(t)
	h.start("--config", h.config(), "--", "--verbose")
	h.wait("the first build")
	h.runner.started()[1].exit(errors.New("exit status 2"))
	waitFor(t, "the crash report", func() bool {
		return strings.Contains(h.stderr.String(), "server exited (exit status 2); waiting for a change")
	})

	// The crashed server has already exited, so nothing is stopped.
	h.change()
	h.wantLog(viteStart, "gen", goBuild, startSrv, "gen", goBuild, startSrv)
	if code := h.stop(); code != 0 {
		t.Errorf("exit code %d", code)
	}
}

func TestDevViteExit(t *testing.T) {
	h := newDevHarness(t)
	h.start("--config", h.config(), "--", "--verbose")
	h.wait("the first build")
	h.runner.started()[0].exit(errors.New("exit status 1"))
	if code := h.exitCode(); code != 1 {
		t.Errorf("exit code %d, want 1", code)
	}
	if s := h.stderr.String(); !strings.Contains(s, "solidgo dev: vite exited: exit status 1") {
		t.Errorf("stderr = %q", s)
	}
	h.wantLog(viteStart, "gen", goBuild, startSrv, stopServer)
}

func TestDevFrontendOnly(t *testing.T) {
	h := newDevHarness(t)
	h.start("--dir", h.dir, "--web-dir", filepath.Join(h.dir, "web"), "--vite-port", "5200",
		"--vite-cmd", "npx vite", "--frontend-only")
	waitFor(t, "vite", func() bool { return len(h.runner.log()) == 1 })
	if code := h.stop(); code != 0 {
		t.Errorf("exit code %d, stderr:\n%s", code, h.stderr.String())
	}
	h.wantLog("start npx vite --host 127.0.0.1 --port 5200 --strictPort", "stop npx")
	if h.watched {
		t.Error("--frontend-only watched the Go sources")
	}
	if s := h.stderr.String(); !strings.Contains(s, "SOLIDGO_DEV=http://127.0.0.1:5200") {
		t.Errorf("stderr = %q, want the SOLIDGO_DEV hint", s)
	}
}

func TestDevFrontendOnlyViteExit(t *testing.T) {
	h := newDevHarness(t)
	h.start("--dir", h.dir, "--frontend-only")
	waitFor(t, "vite", func() bool { return len(h.runner.started()) == 1 })
	h.runner.started()[0].exit(nil)
	if code := h.exitCode(); code != 1 {
		t.Errorf("exit code %d, want 1", code)
	}
	if s := h.stderr.String(); !strings.Contains(s, "vite exited") {
		t.Errorf("stderr = %q", s)
	}
}

func TestParseDevFlags(t *testing.T) {
	dir := t.TempDir()
	config := filepath.Join(dir, "solidgo.yaml")
	writeFile(t, config, "go:\n  args: [a]\nweb:\n  dir: web\n")
	var stderr bytes.Buffer
	opts, code := parseDevFlags([]string{"--config", config, "--web-dir", filepath.Join(dir, "app"), "--", "b", "--", "-c"}, &stderr)
	if code != -1 {
		t.Fatalf("exit code %d, stderr:\n%s", code, stderr.String())
	}
	if want := []string{"a", "b", "--", "-c"}; !reflect.DeepEqual(opts.goArgs, want) {
		t.Errorf("goArgs = %q, want %q", opts.goArgs, want)
	}
	if want := filepath.Join(dir, "app", "src", "capabilities.gen.ts"); opts.cfg.Codegen.Out != want {
		t.Errorf("codegen.out = %s, want %s", opts.cfg.Codegen.Out, want)
	}
	if opts.cfg.Web.VitePort != 5173 {
		t.Errorf("vite port = %d", opts.cfg.Web.VitePort)
	}

	tests := []struct {
		name   string
		args   []string
		code   int
		stderr string
	}{
		{"positional", []string{"x"}, 2, `unexpected argument "x" (put server arguments after --)`},
		{"bad interval", []string{"--interval", "0s"}, 2, "--interval must be positive"},
		{"bad port", []string{"--vite-port", "70000"}, 2, "--vite-port must be a port number"},
		{"empty vite-cmd", []string{"--vite-cmd", " "}, 2, "--vite-cmd is empty"},
		{"pattern", []string{"--pkg", "./..."}, 2, "must be one directory"},
		{"missing config", []string{"--config", filepath.Join(dir, "nope.yaml")}, 1, "nope.yaml"},
		{"help", []string{"-h"}, 0, "-frontend-only"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var stderr bytes.Buffer
			if _, code := parseDevFlags(tt.args, &stderr); code != tt.code {
				t.Errorf("exit code %d, want %d", code, tt.code)
			}
			if !strings.Contains(stderr.String(), tt.stderr) {
				t.Errorf("stderr = %q, want it to contain %q", stderr.String(), tt.stderr)
			}
		})
	}
}

func TestGoBuildTarget(t *testing.T) {
	root := filepath.Join(t.TempDir(), "mod")
	tests := []struct{ pkg, want string }{
		{".", "."},
		{"./cmd/api", "./cmd/api"},
		{"cmd/api", "./cmd/api"},
		{"../other", filepath.Join(filepath.Dir(root), "other")},
	}
	for _, tt := range tests {
		cfg := Config{Go: GoConfig{Dir: root, Pkg: tt.pkg}}
		if got := goBuildTarget(&cfg); got != tt.want {
			t.Errorf("goBuildTarget(%q) = %q, want %q", tt.pkg, got, tt.want)
		}
	}
}
