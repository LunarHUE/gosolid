package ipc_test

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/lunarhue/gosolid/go/gosolid"
	"github.com/lunarhue/gosolid/go/runtime/ipc"
)

// fakeRuntime renders with a func, so tests script what the worker does.
type fakeRuntime struct {
	render func(ctx context.Context, req gosolid.RenderRequest, data gosolid.DataFunc, out io.Writer) error
}

func (f *fakeRuntime) Render(ctx context.Context, req gosolid.RenderRequest, data gosolid.DataFunc, out io.Writer) error {
	return f.render(ctx, req, data, out)
}

func (*fakeRuntime) Close() error { return nil }

func renderFunc(fn func(ctx context.Context, req gosolid.RenderRequest, data gosolid.DataFunc, out io.Writer) error) *fakeRuntime {
	return &fakeRuntime{render: fn}
}

// socketPath returns a socket path short enough for sun_path, in a
// directory removed after the test.
func socketPath(t *testing.T) string {
	t.Helper()
	dir, err := os.MkdirTemp("", "ipc")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	return filepath.Join(dir, "w.sock")
}

type worker struct {
	srv    *ipc.Server
	served chan error
}

// startWorker serves rt on path until the test ends.
func startWorker(t *testing.T, path string, rt gosolid.Runtime, cfg ipc.ServerConfig) *worker {
	t.Helper()
	l, err := ipc.Listen(t.Context(), path, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Logger == nil {
		cfg.Logger = slog.New(slog.DiscardHandler)
	}
	w := &worker{srv: ipc.NewServer(rt, cfg), served: make(chan error, 1)}
	go func() { w.served <- w.srv.Serve(l) }()
	t.Cleanup(func() { w.stop(t) })
	return w
}

// stop closes the worker and checks Serve returned ErrServerClosed. It is
// safe to call twice.
func (w *worker) stop(t *testing.T) {
	t.Helper()
	_ = w.srv.Close()
	select {
	case err, ok := <-w.served:
		if ok && !errors.Is(err, ipc.ErrServerClosed) {
			t.Errorf("Serve = %v, want ErrServerClosed", err)
		}
		if ok {
			close(w.served)
		}
	case <-time.After(5 * time.Second):
		t.Error("Serve didn't return after Close")
	}
}

// countingDial dials path and counts the connections made.
func countingDial(path string, n *atomic.Int32) func(context.Context) (net.Conn, error) {
	return func(ctx context.Context) (net.Conn, error) {
		n.Add(1)
		var d net.Dialer
		return d.DialContext(ctx, "unix", path)
	}
}

func newClient(t *testing.T, cfg ipc.ClientConfig) *ipc.Client {
	t.Helper()
	c, err := ipc.NewClient(cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = c.Close() })
	return c
}

var pageReq = gosolid.RenderRequest{URL: "/", BuildID: "b1", Views: []gosolid.ViewRequest{{Name: "page", Path: "/"}}}

func noData(context.Context, int, string) (any, error) { return nil, errors.New("no data") }

// flushRecorder keeps what was written and closes flushed on the first
// Flush.
type flushRecorder struct {
	mu      sync.Mutex
	buf     strings.Builder
	flushes int
	once    sync.Once
	flushed chan struct{}
}

func newFlushRecorder() *flushRecorder { return &flushRecorder{flushed: make(chan struct{})} }

func (r *flushRecorder) Write(p []byte) (int, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.buf.Write(p)
}

func (r *flushRecorder) Flush() {
	r.mu.Lock()
	r.flushes++
	r.mu.Unlock()
	r.once.Do(func() { close(r.flushed) })
}

func (r *flushRecorder) String() string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.buf.String()
}

// The shell must reach the response, flushed, while a loader is still
// running, and the request must reach the runtime intact.
func TestStreamsShellBeforeData(t *testing.T) {
	path := socketPath(t)
	startWorker(t, path, renderFunc(func(ctx context.Context, req gosolid.RenderRequest, data gosolid.DataFunc, out io.Writer) error {
		if _, err := io.WriteString(out, "<shell>"); err != nil {
			return err
		}
		v, err := data(ctx, 0, "slow")
		if err != nil {
			return err
		}
		b, err := json.Marshal(map[string]any{"v": v, "req": req})
		if err != nil {
			return err
		}
		_, err = out.Write(b)
		return err
	}), ipc.ServerConfig{})
	c := newClient(t, ipc.ClientConfig{Socket: path})

	rec := newFlushRecorder()
	req := gosolid.RenderRequest{
		URL:           "/m/1?tab=logs",
		BuildID:       "b7",
		Nonce:         "testNonce",
		Views:         []gosolid.ViewRequest{{Name: "page", Path: "/m/1"}},
		Contexts:      []map[string]any{{"auth": map[string]any{"id": json.Number("9007199254740993")}}},
		Routes:        []gosolid.RenderRoute{{ID: "machine", Params: map[string]string{"id": "1"}, ClientMetaOnly: true}},
		TrailingSlash: gosolid.TrailingSlashAlways,
	}
	err := c.Render(t.Context(), req, func(_ context.Context, view int, key string) (any, error) {
		select {
		case <-rec.flushed:
		case <-time.After(5 * time.Second):
			return nil, errors.New("shell not flushed before the loader ran")
		}
		return map[string]any{"view": view, "key": key}, nil
	}, rec)
	if err != nil {
		t.Fatal(err)
	}
	got := rec.String()
	want := `<shell>{"req":{"URL":"/m/1?tab=logs","BuildID":"b7","Nonce":"testNonce","Views":[{"name":"page","path":"/m/1"}],"Contexts":[{"auth":{"id":9007199254740993}}],"Routes":[{"id":"machine","params":{"id":"1"},"clientMetaOnly":true}],"TrailingSlash":"always"},"v":{"key":"slow","view":0}}`
	if got != want {
		t.Errorf("body\n got %s\nwant %s", got, want)
	}
}

// Each loader error must reach the runtime as an error that matches the
// same sentinel, so the engine maps it to the same code the page sees.
func TestDataErrors(t *testing.T) {
	path := socketPath(t)
	keys := []string{"unknown", "undeclared", "deadline", "canceled", "missing", "forbidden", "boom", "panic", "func", "big", "nil", "ok"}
	startWorker(t, path, renderFunc(func(ctx context.Context, _ gosolid.RenderRequest, data gosolid.DataFunc, out io.Writer) error {
		for _, k := range keys {
			v, err := data(ctx, 0, k)
			var got string
			switch {
			case err == nil:
				b, _ := json.Marshal(v)
				got = string(b)
			case errors.Is(err, gosolid.ErrUnknownCapability):
				got = "unknown-capability"
			case errors.Is(err, gosolid.ErrUndeclaredCapability):
				got = "undeclared-capability"
			case errors.Is(err, context.DeadlineExceeded):
				got = "deadline"
			case errors.Is(err, context.Canceled):
				got = "canceled"
			case errors.Is(err, gosolid.ErrNotFound):
				got = "not-found"
			case errors.Is(err, gosolid.Status(http.StatusForbidden)):
				got = "forbidden"
			case strings.Contains(err.Error(), "panicked"):
				got = "panicked"
			case strings.Contains(err.Error(), "frame too large"):
				got = "too-large"
			default:
				got = "error:" + err.Error()
			}
			if _, err := fmt.Fprintf(out, "%s=%s;", k, got); err != nil {
				return err
			}
		}
		return nil
	}), ipc.ServerConfig{MaxFrameBytes: 4096})
	c := newClient(t, ipc.ClientConfig{Socket: path})

	var out strings.Builder
	err := c.Render(t.Context(), pageReq, func(_ context.Context, _ int, key string) (any, error) {
		switch key {
		case "unknown":
			return nil, fmt.Errorf("call x: %w", gosolid.ErrUnknownCapability)
		case "undeclared":
			return nil, fmt.Errorf("route r: %w", gosolid.ErrUndeclaredCapability)
		case "deadline":
			return nil, context.DeadlineExceeded
		case "canceled":
			return nil, context.Canceled
		case "missing":
			return nil, fmt.Errorf("machine: %w", gosolid.ErrNotFound)
		case "forbidden":
			return nil, gosolid.Status(http.StatusUnauthorized)
		case "boom":
			return nil, errors.New("boom")
		case "panic":
			panic("loader bug")
		case "func":
			return func() {}, nil
		case "big":
			return strings.Repeat("x", 8000), nil
		case "nil":
			return nil, nil
		}
		return map[string]int{"n": 1}, nil
	}, &out)
	if err != nil {
		t.Fatal(err)
	}
	want := "unknown=unknown-capability;undeclared=undeclared-capability;deadline=deadline;canceled=canceled;missing=not-found;forbidden=forbidden;" +
		"boom=error:boom;panic=panicked;func=error:json: unsupported type: func();big=too-large;nil=null;ok={\"n\":1};"
	if out.String() != want {
		t.Errorf("body\n got %s\nwant %s", out.String(), want)
	}
}

type busyErr struct{}

func (busyErr) Error() string { return "all engines busy" }
func (busyErr) Busy() bool    { return true }

// Render errors keep their message, their busy flag and the context
// sentinel they wrapped, and the connection stays in the pool.
func TestRenderErrors(t *testing.T) {
	path := socketPath(t)
	startWorker(t, path, renderFunc(func(_ context.Context, req gosolid.RenderRequest, _ gosolid.DataFunc, out io.Writer) error {
		switch req.URL {
		case "/busy":
			return fmt.Errorf("pool: %w", busyErr{})
		case "/gosolid-busy":
			return gosolid.ErrRuntimeBusy
		case "/timeout":
			return fmt.Errorf("render timed out: %w", context.DeadlineExceeded)
		case "/panic":
			panic("runtime bug")
		case "/js":
			_, _ = io.WriteString(out, "partial")
			return errors.New("quickjs: ReferenceError: window is not defined")
		}
		return nil
	}), ipc.ServerConfig{})
	var dials atomic.Int32
	c := newClient(t, ipc.ClientConfig{Dial: countingDial(path, &dials)})

	render := func(url string) (string, error) {
		var out strings.Builder
		req := pageReq
		req.URL = url
		err := c.Render(t.Context(), req, noData, &out)
		return out.String(), err
	}
	var b interface{ Busy() bool }
	for _, url := range []string{"/busy", "/gosolid-busy"} {
		if _, err := render(url); !errors.As(err, &b) || !b.Busy() {
			t.Errorf("%s: %v, want a busy error", url, err)
		}
	}
	if _, err := render("/timeout"); !errors.Is(err, context.DeadlineExceeded) || (errors.As(err, &b) && b.Busy()) {
		t.Errorf("timeout: %v", err)
	}
	if _, err := render("/panic"); err == nil || !strings.Contains(err.Error(), "runtime bug") {
		t.Errorf("panic: %v", err)
	}
	out, err := render("/js")
	var re *ipc.RemoteError
	if !errors.As(err, &re) || re.Message != "quickjs: ReferenceError: window is not defined" || out != "partial" {
		t.Errorf("js error: %v, body %q", err, out)
	}
	if _, err := render("/"); err != nil {
		t.Errorf("ok: %v", err)
	}
	if n := dials.Load(); n != 1 {
		t.Errorf("dialed %d times, want 1: errors must leave the connection pooled", n)
	}
}

// Canceling the client's context ends the render in the worker too, and
// Render returns at once.
func TestCancel(t *testing.T) {
	path := socketPath(t)
	started := make(chan struct{}, 1)
	ended := make(chan error, 1)
	startWorker(t, path, renderFunc(func(ctx context.Context, _ gosolid.RenderRequest, _ gosolid.DataFunc, out io.Writer) error {
		_, _ = io.WriteString(out, "<shell>")
		started <- struct{}{}
		<-ctx.Done()
		ended <- ctx.Err()
		return ctx.Err()
	}), ipc.ServerConfig{})
	c := newClient(t, ipc.ClientConfig{Socket: path})

	ctx, cancel := context.WithCancel(t.Context())
	go func() {
		<-started
		cancel()
	}()
	start := time.Now()
	err := c.Render(ctx, pageReq, noData, io.Discard)
	if !errors.Is(err, context.Canceled) {
		t.Errorf("Render = %v, want context.Canceled", err)
	}
	if d := time.Since(start); d > 2*time.Second {
		t.Errorf("Render took %v after cancel", d)
	}
	select {
	case err := <-ended:
		if !errors.Is(err, context.Canceled) {
			t.Errorf("worker render ctx = %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the worker's render wasn't canceled")
	}

	// The client-side render timeout does the same.
	c2 := newClient(t, ipc.ClientConfig{Socket: path, RenderTimeout: 50 * time.Millisecond})
	err = c2.Render(t.Context(), pageReq, noData, io.Discard)
	if !errors.Is(err, ipc.ErrRenderTimeout) || !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("timeout = %v, want ErrRenderTimeout", err)
	}
	select {
	case werr := <-ended:
		if !errors.Is(werr, context.Canceled) {
			t.Errorf("worker cancel err = %v", werr)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the worker's render wasn't canceled after the client timed out")
	}
}

// A loader still running when the render is canceled gets a canceled
// context.
func TestCancelReachesLoader(t *testing.T) {
	path := socketPath(t)
	startWorker(t, path, renderFunc(func(ctx context.Context, _ gosolid.RenderRequest, data gosolid.DataFunc, _ io.Writer) error {
		_, err := data(ctx, 0, "slow")
		return err
	}), ipc.ServerConfig{})
	c := newClient(t, ipc.ClientConfig{Socket: path})

	ctx, cancel := context.WithCancel(t.Context())
	loaderDone := make(chan error, 1)
	err := c.Render(ctx, pageReq, func(lctx context.Context, _ int, _ string) (any, error) {
		cancel()
		<-lctx.Done()
		loaderDone <- lctx.Err()
		return nil, lctx.Err()
	}, io.Discard)
	if !errors.Is(err, context.Canceled) {
		t.Errorf("Render = %v", err)
	}
	select {
	case lerr := <-loaderDone:
		if !errors.Is(lerr, context.Canceled) {
			t.Errorf("loader err = %v", lerr)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("loader context not canceled")
	}
}

// A pooled connection to a worker that restarted is retried on a new one.
func TestReconnect(t *testing.T) {
	path := socketPath(t)
	ok := renderFunc(func(_ context.Context, _ gosolid.RenderRequest, _ gosolid.DataFunc, out io.Writer) error {
		_, err := io.WriteString(out, "ok")
		return err
	})
	w := startWorker(t, path, ok, ipc.ServerConfig{})
	var dials atomic.Int32
	c := newClient(t, ipc.ClientConfig{Dial: countingDial(path, &dials)})
	render := func() (string, error) {
		var out strings.Builder
		err := c.Render(t.Context(), pageReq, noData, &out)
		return out.String(), err
	}
	if out, err := render(); err != nil || out != "ok" {
		t.Fatalf("first render = %q, %v", out, err)
	}

	w.stop(t)
	if _, err := render(); err == nil {
		t.Fatal("render with the worker down succeeded")
	}
	startWorker(t, path, ok, ipc.ServerConfig{})
	if out, err := render(); err != nil || out != "ok" {
		t.Fatalf("render after restart = %q, %v", out, err)
	}
	// One dial each: the first render, the down render's retry (the
	// stale connection failed first), and the render after the restart.
	if n := dials.Load(); n != 3 {
		t.Errorf("dialed %d times, want 3", n)
	}
}

func TestBusy(t *testing.T) {
	path := socketPath(t)
	release := make(chan struct{})
	started := make(chan struct{}, 1)
	startWorker(t, path, renderFunc(func(ctx context.Context, req gosolid.RenderRequest, _ gosolid.DataFunc, _ io.Writer) error {
		if req.URL == "/slow" {
			started <- struct{}{}
			select {
			case <-release:
			case <-ctx.Done():
			}
		}
		return nil
	}), ipc.ServerConfig{})
	c := newClient(t, ipc.ClientConfig{Socket: path, MaxConns: 1, AcquireTimeout: 30 * time.Millisecond})

	slow := make(chan error, 1)
	go func() {
		req := pageReq
		req.URL = "/slow"
		slow <- c.Render(context.Background(), req, noData, io.Discard)
	}()
	<-started
	err := c.Render(t.Context(), pageReq, noData, io.Discard)
	var b interface{ Busy() bool }
	if !errors.Is(err, ipc.ErrBusy) || !errors.As(err, &b) || !b.Busy() {
		t.Errorf("second render = %v, want ErrBusy", err)
	}
	close(release)
	if err := <-slow; err != nil {
		t.Errorf("slow render = %v", err)
	}
	if err := c.Render(t.Context(), pageReq, noData, io.Discard); err != nil {
		t.Errorf("render after release = %v", err)
	}
}

// Many renders at once share a small pool.
func TestConcurrentRenders(t *testing.T) {
	path := socketPath(t)
	startWorker(t, path, renderFunc(func(ctx context.Context, req gosolid.RenderRequest, data gosolid.DataFunc, out io.Writer) error {
		if _, err := fmt.Fprintf(out, "%s:", req.URL); err != nil {
			return err
		}
		var wg sync.WaitGroup
		vals := make([]any, 3)
		errs := make([]error, 3)
		for i := range 3 {
			wg.Go(func() { vals[i], errs[i] = data(ctx, 0, fmt.Sprint(i)) })
		}
		wg.Wait()
		if err := errors.Join(errs...); err != nil {
			return err
		}
		b, _ := json.Marshal(vals)
		_, err := out.Write(b)
		return err
	}), ipc.ServerConfig{})
	c := newClient(t, ipc.ClientConfig{Socket: path, MaxConns: 4, AcquireTimeout: 10 * time.Second})

	var wg sync.WaitGroup
	for i := range 40 {
		wg.Go(func() {
			req := pageReq
			req.URL = fmt.Sprintf("/p%d", i)
			var out strings.Builder
			err := c.Render(t.Context(), req, func(_ context.Context, _ int, key string) (any, error) {
				return req.URL + "/" + key, nil
			}, &out)
			want := fmt.Sprintf(`/p%d:["/p%d/0","/p%d/1","/p%d/2"]`, i, i, i, i)
			if err != nil || out.String() != want {
				t.Errorf("render %d = %q, %v", i, out.String(), err)
			}
		})
	}
	wg.Wait()
}

func TestFetchLimit(t *testing.T) {
	path := socketPath(t)
	startWorker(t, path, renderFunc(func(ctx context.Context, _ gosolid.RenderRequest, data gosolid.DataFunc, _ io.Writer) error {
		for range 5 {
			if _, err := data(ctx, 0, "k"); err != nil {
				return err
			}
		}
		return nil
	}), ipc.ServerConfig{})
	c := newClient(t, ipc.ClientConfig{Socket: path, MaxFetchesPerRender: 2})
	err := c.Render(t.Context(), pageReq, func(context.Context, int, string) (any, error) { return 1, nil }, io.Discard)
	if !errors.Is(err, ipc.ErrFetchLimit) {
		t.Errorf("Render = %v, want ErrFetchLimit", err)
	}
}

type failWriter struct{}

func (failWriter) Write([]byte) (int, error) { return 0, errors.New("client gone") }

// A response write that fails ends the render on both sides.
func TestResponseWriteFails(t *testing.T) {
	path := socketPath(t)
	ended := make(chan struct{})
	startWorker(t, path, renderFunc(func(ctx context.Context, _ gosolid.RenderRequest, _ gosolid.DataFunc, out io.Writer) error {
		defer close(ended)
		_, _ = io.WriteString(out, "<shell>")
		<-ctx.Done()
		return ctx.Err()
	}), ipc.ServerConfig{})
	c := newClient(t, ipc.ClientConfig{Socket: path})
	err := c.Render(t.Context(), pageReq, noData, failWriter{})
	if err == nil || !strings.Contains(err.Error(), "client gone") {
		t.Errorf("Render = %v", err)
	}
	select {
	case <-ended:
	case <-time.After(5 * time.Second):
		t.Fatal("worker render still running")
	}
}

func TestShutdown(t *testing.T) {
	path := socketPath(t)
	release := make(chan struct{})
	started := make(chan struct{}, 1)
	w := startWorker(t, path, renderFunc(func(ctx context.Context, req gosolid.RenderRequest, _ gosolid.DataFunc, out io.Writer) error {
		if req.URL == "/slow" {
			started <- struct{}{}
			select {
			case <-release:
			case <-ctx.Done():
				return ctx.Err()
			}
		}
		_, err := io.WriteString(out, "done")
		return err
	}), ipc.ServerConfig{})
	c := newClient(t, ipc.ClientConfig{Socket: path})

	slow := make(chan string, 1)
	go func() {
		req := pageReq
		req.URL = "/slow"
		var out strings.Builder
		err := c.Render(context.Background(), req, noData, &out)
		slow <- fmt.Sprint(out.String(), err)
	}()
	<-started
	shut := make(chan error, 1)
	go func() { shut <- w.srv.Shutdown(context.Background()) }()
	select {
	case err := <-shut:
		t.Fatalf("Shutdown returned %v with a render in flight", err)
	case <-time.After(50 * time.Millisecond):
	}
	if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("socket file after Shutdown: %v", err)
	}
	if err := c.Render(t.Context(), pageReq, noData, io.Discard); err == nil {
		t.Error("render after Shutdown succeeded")
	}
	close(release)
	if got := <-slow; got != "done<nil>" {
		t.Errorf("render in flight = %q", got)
	}
	if err := <-shut; err != nil {
		t.Errorf("Shutdown = %v", err)
	}
}

func TestShutdownTimeout(t *testing.T) {
	path := socketPath(t)
	started := make(chan struct{}, 1)
	canceled := make(chan struct{})
	w := startWorker(t, path, renderFunc(func(ctx context.Context, _ gosolid.RenderRequest, _ gosolid.DataFunc, _ io.Writer) error {
		started <- struct{}{}
		<-ctx.Done()
		close(canceled)
		return ctx.Err()
	}), ipc.ServerConfig{})
	c := newClient(t, ipc.ClientConfig{Socket: path})
	rendered := make(chan error, 1)
	go func() { rendered <- c.Render(context.Background(), pageReq, noData, io.Discard) }()
	<-started
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Millisecond)
	defer cancel()
	if err := w.srv.Shutdown(ctx); !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("Shutdown = %v, want DeadlineExceeded", err)
	}
	select {
	case <-canceled:
	case <-time.After(5 * time.Second):
		t.Fatal("render not canceled after the Shutdown deadline")
	}
	if err := <-rendered; err == nil {
		t.Error("canceled render succeeded")
	}
}

// The client works as a gosolid.App's Runtime: pages stream, data comes
// from the App's own routes, and a busy worker means 503.
func TestApp(t *testing.T) {
	path := socketPath(t)
	startWorker(t, path, renderFunc(func(ctx context.Context, req gosolid.RenderRequest, data gosolid.DataFunc, out io.Writer) error {
		if req.URL == "/busy" {
			return busyErr{}
		}
		_, err := data(ctx, 0, "secret")
		_, werr := fmt.Fprintf(out, "<p>%s undeclared=%t</p>", req.URL, errors.Is(err, gosolid.ErrUndeclaredCapability))
		return werr
	}), ipc.ServerConfig{})
	c := newClient(t, ipc.ClientConfig{Socket: path})
	app, err := gosolid.New(
		gosolid.WithRuntime(c),
		gosolid.WithLogger(gosolid.LoggerConfig{Handler: slog.DiscardHandler, DisableRequestLogs: true}),
	)
	if err != nil {
		t.Fatal(err)
	}
	rec := httptest.NewRecorder()
	app.ServeHTTP(rec, httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/x", http.NoBody))
	if rec.Code != http.StatusOK || rec.Body.String() != "<p>/x undeclared=true</p>" {
		t.Errorf("page = %d %q", rec.Code, rec.Body.String())
	}
	rec = httptest.NewRecorder()
	app.ServeHTTP(rec, httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/busy", http.NoBody))
	if rec.Code != http.StatusServiceUnavailable || rec.Header().Get("Retry-After") != "1" {
		t.Errorf("busy = %d Retry-After %q", rec.Code, rec.Header().Get("Retry-After"))
	}
}

func TestClosedClient(t *testing.T) {
	c := newClient(t, ipc.ClientConfig{Socket: socketPath(t)})
	if err := c.Close(); err != nil {
		t.Fatal(err)
	}
	if err := c.Render(t.Context(), pageReq, noData, io.Discard); !errors.Is(err, ipc.ErrClosed) {
		t.Errorf("Render after Close = %v", err)
	}
	if _, err := ipc.NewClient(ipc.ClientConfig{}); err == nil {
		t.Error("NewClient without a socket succeeded")
	}
}

// rawFrame encodes one frame by hand, as a hostile peer would.
func rawFrame(typ byte, seq uint32, payload []byte) []byte {
	b := make([]byte, 9, 9+len(payload))
	binary.BigEndian.PutUint32(b[0:4], uint32(len(payload)))
	b[4] = typ
	binary.BigEndian.PutUint32(b[5:9], seq)
	return append(b, payload...)
}

const (
	typHello  = 1
	typRender = 2
	typChunk  = 5
)

// fakePeer accepts one connection on path and runs fn on it.
func fakePeer(t *testing.T, path string, fn func(net.Conn)) {
	t.Helper()
	l, err := ipc.Listen(t.Context(), path, 0)
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan struct{})
	t.Cleanup(func() {
		_ = l.Close()
		<-done
	})
	go func() {
		defer close(done)
		nc, err := l.Accept()
		if err != nil {
			return
		}
		defer func() { _ = nc.Close() }()
		fn(nc)
	}()
}

func readFrame(t *testing.T, r io.Reader) (byte, []byte) {
	var hdr [9]byte
	if _, err := io.ReadFull(r, hdr[:]); err != nil {
		t.Error(err)
		return 0, nil
	}
	p := make([]byte, binary.BigEndian.Uint32(hdr[0:4]))
	if _, err := io.ReadFull(r, p); err != nil {
		t.Error(err)
	}
	return hdr[4], p
}

// A worker that misbehaves can't make the client allocate a huge frame,
// speak another version, or answer a render that isn't running.
func TestHostileWorker(t *testing.T) {
	for _, tc := range []struct {
		name string
		send func(net.Conn)
		want error
	}{
		{"version", func(nc net.Conn) {
			_, _ = nc.Write(rawFrame(typHello, 0, []byte(`{"version":99,"maxFrameBytes":65536}`)))
		}, ipc.ErrProtocol},
		{"huge frame", func(nc net.Conn) {
			_, _ = nc.Write(rawFrame(typHello, 0, []byte(`{"version":1,"maxFrameBytes":65536}`)))
			hdr := rawFrame(typChunk, 1, nil)
			binary.BigEndian.PutUint32(hdr[0:4], 1<<31)
			_, _ = nc.Write(hdr)
		}, ipc.ErrFrameTooLarge},
		{"wrong render", func(nc net.Conn) {
			_, _ = nc.Write(rawFrame(typHello, 0, []byte(`{"version":1,"maxFrameBytes":65536}`)))
			_, _ = nc.Write(rawFrame(typChunk, 7, []byte("x")))
		}, ipc.ErrProtocol},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path := socketPath(t)
			fakePeer(t, path, func(nc net.Conn) {
				tc.send(nc)
				// Wait for the client to hang up.
				_, _ = io.Copy(io.Discard, nc)
			})
			c := newClient(t, ipc.ClientConfig{Socket: path, MaxFrameBytes: 1 << 20})
			err := c.Render(t.Context(), pageReq, noData, io.Discard)
			if !errors.Is(err, tc.want) {
				t.Errorf("Render = %v, want %v", err, tc.want)
			}
		})
	}
}

// A client that sends a frame over the worker's limit is dropped, and the
// worker keeps serving others.
func TestHostileClient(t *testing.T) {
	path := socketPath(t)
	startWorker(t, path, renderFunc(func(context.Context, gosolid.RenderRequest, gosolid.DataFunc, io.Writer) error {
		return nil
	}), ipc.ServerConfig{MaxFrameBytes: 4096})

	var d net.Dialer
	nc, err := d.DialContext(t.Context(), "unix", path)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = nc.Close() }()
	if typ, _ := readFrame(t, nc); typ != typHello {
		t.Fatalf("first frame type %d", typ)
	}
	_, _ = nc.Write(rawFrame(typHello, 0, []byte(`{"version":1,"maxFrameBytes":65536}`)))
	hdr := rawFrame(typRender, 1, nil)
	binary.BigEndian.PutUint32(hdr[0:4], 1<<20)
	_, _ = nc.Write(hdr)
	_ = nc.SetReadDeadline(time.Now().Add(5 * time.Second))
	if _, err := nc.Read(make([]byte, 1)); !errors.Is(err, io.EOF) {
		t.Errorf("read after a huge frame = %v, want EOF", err)
	}

	c := newClient(t, ipc.ClientConfig{Socket: path})
	if err := c.Render(t.Context(), pageReq, noData, io.Discard); err != nil {
		t.Errorf("render after the hostile client = %v", err)
	}
}

// syncBuffer collects log output written from many goroutines.
type syncBuffer struct {
	mu  sync.Mutex
	buf strings.Builder
}

func (b *syncBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *syncBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

// debugLog returns a logger that keeps every level, and its output.
func debugLog() (*slog.Logger, *syncBuffer) {
	b := new(syncBuffer)
	return slog.New(slog.NewTextHandler(b, &slog.HandlerOptions{Level: slog.LevelDebug})), b
}

// drain waits until the worker finished with every connection, so its log
// is complete.
func (w *worker) drain(t *testing.T) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	if err := w.srv.Shutdown(ctx); err != nil {
		t.Errorf("Shutdown = %v", err)
	}
}

// Ping answers for a running worker, even with every connection rendering,
// and the worker logs nothing at any level.
func TestPing(t *testing.T) {
	path := socketPath(t)
	log, logged := debugLog()
	rendering, release := make(chan struct{}), make(chan struct{})
	w := startWorker(t, path, renderFunc(func(context.Context, gosolid.RenderRequest, gosolid.DataFunc, io.Writer) error {
		close(rendering)
		<-release
		return nil
	}), ipc.ServerConfig{Logger: log})
	c := newClient(t, ipc.ClientConfig{Socket: path, MaxConns: 1, AcquireTimeout: time.Millisecond})

	for range 20 {
		if err := c.Ping(t.Context()); err != nil {
			t.Fatalf("Ping = %v", err)
		}
	}
	rendered := make(chan error, 1)
	go func() { rendered <- c.Render(t.Context(), pageReq, noData, io.Discard) }()
	select {
	case <-rendering:
	case err := <-rendered:
		t.Fatalf("Render returned early: %v", err)
	}
	if err := c.Ping(t.Context()); err != nil {
		t.Errorf("Ping during a render = %v", err)
	}
	close(release)
	if err := <-rendered; err != nil {
		t.Errorf("Render = %v", err)
	}

	w.drain(t)
	if logged.String() != "" {
		t.Errorf("worker logged:\n%s", logged)
	}
	if err := c.Ping(t.Context()); err == nil {
		t.Error("Ping succeeded with the worker stopped")
	}
}

func TestPingErrors(t *testing.T) {
	t.Run("closed client", func(t *testing.T) {
		c := newClient(t, ipc.ClientConfig{Socket: socketPath(t)})
		_ = c.Close()
		if err := c.Ping(t.Context()); !errors.Is(err, ipc.ErrClosed) {
			t.Errorf("Ping = %v, want ErrClosed", err)
		}
	})
	t.Run("version", func(t *testing.T) {
		path := socketPath(t)
		fakePeer(t, path, func(nc net.Conn) {
			_, _ = nc.Write(rawFrame(typHello, 0, []byte(`{"version":99,"maxFrameBytes":65536}`)))
			_, _ = io.Copy(io.Discard, nc)
		})
		c := newClient(t, ipc.ClientConfig{Socket: path})
		if err := c.Ping(t.Context()); !errors.Is(err, ipc.ErrProtocol) {
			t.Errorf("Ping = %v, want ErrProtocol", err)
		}
	})
	// A socket systemd holds open accepts connections with no worker behind
	// it. Dialing it works, so only the missing hello tells.
	silent := func(t *testing.T) string {
		path := socketPath(t)
		l, err := ipc.Listen(t.Context(), path, 0o600)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = l.Close() })
		return path
	}
	t.Run("no hello", func(t *testing.T) {
		c := newClient(t, ipc.ClientConfig{Socket: silent(t), DialTimeout: 50 * time.Millisecond})
		if err := c.Ping(t.Context()); err == nil {
			t.Error("Ping succeeded without a hello")
		}
	})
	t.Run("canceled", func(t *testing.T) {
		c := newClient(t, ipc.ClientConfig{Socket: silent(t), DialTimeout: time.Minute})
		ctx, cancel := context.WithCancel(t.Context())
		time.AfterFunc(50*time.Millisecond, cancel)
		if err := c.Ping(ctx); !errors.Is(err, context.Canceled) {
			t.Errorf("Ping = %v, want context.Canceled", err)
		}
		if err := c.Ping(ctx); !errors.Is(err, context.Canceled) {
			t.Errorf("Ping with an ended context = %v, want context.Canceled", err)
		}
	})
}

// A client that hangs up before its hello is a probe, logged at debug
// level. One that stalls or sends something wrong is still a warning.
func TestHelloLogLevel(t *testing.T) {
	hello := rawFrame(typHello, 0, []byte(`{"version":1,"maxFrameBytes":65536}`))
	readHello := func(t *testing.T, nc net.Conn) {
		if typ, _ := readFrame(t, nc); typ != typHello {
			t.Errorf("first frame type %d", typ)
		}
	}
	sendThenClose := func(b []byte) func(*testing.T, net.Conn) {
		return func(t *testing.T, nc net.Conn) {
			readHello(t, nc)
			_, _ = nc.Write(b)
		}
	}
	for _, tc := range []struct {
		name  string
		probe func(*testing.T, net.Conn)
		level string
	}{
		{"close after dial", func(*testing.T, net.Conn) {}, "DEBUG"},
		{"close after the worker's hello", readHello, "DEBUG"},
		{"stall", func(t *testing.T, nc net.Conn) {
			readHello(t, nc)
			_, _ = io.Copy(io.Discard, nc)
		}, "WARN"},
		{"partial header", sendThenClose(hello[:4]), "WARN"},
		{"header without payload", sendThenClose(hello[:9]), "WARN"},
		{"partial payload", sendThenClose(hello[:12]), "WARN"},
		{"malformed hello", sendThenClose(rawFrame(typHello, 0, []byte("nope"))), "WARN"},
		{"wrong version", sendThenClose(rawFrame(typHello, 0, []byte(`{"version":99,"maxFrameBytes":65536}`))), "WARN"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path := socketPath(t)
			log, logged := debugLog()
			startWorker(t, path, renderFunc(nil), ipc.ServerConfig{Logger: log, HandshakeTimeout: 200 * time.Millisecond})
			var d net.Dialer
			// Repeat, since how the worker sees a close depends on timing.
			const probes = 10
			for range probes {
				nc, err := d.DialContext(t.Context(), "unix", path)
				if err != nil {
					t.Fatal(err)
				}
				tc.probe(t, nc)
				_ = nc.Close()
			}
			deadline := time.Now().Add(5 * time.Second)
			for strings.Count(logged.String(), "\n") < probes && time.Now().Before(deadline) {
				time.Sleep(time.Millisecond)
			}
			if got := strings.Count(logged.String(), "level="+tc.level+" "); got != probes || strings.Count(logged.String(), "\n") != probes {
				t.Errorf("want %d lines, all %s; got:\n%s", probes, tc.level, logged)
			}
		})
	}
}

// A request bigger than the worker accepts fails without breaking the
// connection.
func TestRequestTooLarge(t *testing.T) {
	path := socketPath(t)
	startWorker(t, path, renderFunc(func(context.Context, gosolid.RenderRequest, gosolid.DataFunc, io.Writer) error {
		return nil
	}), ipc.ServerConfig{MaxFrameBytes: 4096})
	var dials atomic.Int32
	c := newClient(t, ipc.ClientConfig{Dial: countingDial(path, &dials)})
	req := pageReq
	req.URL = "/" + strings.Repeat("a", 5000)
	if err := c.Render(t.Context(), req, noData, io.Discard); !errors.Is(err, ipc.ErrFrameTooLarge) {
		t.Errorf("Render = %v, want ErrFrameTooLarge", err)
	}
	if err := c.Render(t.Context(), pageReq, noData, io.Discard); err != nil {
		t.Errorf("next render = %v", err)
	}
	if n := dials.Load(); n != 1 {
		t.Errorf("dialed %d times, want 1", n)
	}
}

// Chunks bigger than the client's frame limit arrive split, in order.
func TestLargeChunkSplit(t *testing.T) {
	path := socketPath(t)
	body := strings.Repeat("0123456789", 3000)
	startWorker(t, path, renderFunc(func(_ context.Context, _ gosolid.RenderRequest, _ gosolid.DataFunc, out io.Writer) error {
		_, err := io.WriteString(out, body)
		return err
	}), ipc.ServerConfig{})
	c := newClient(t, ipc.ClientConfig{Socket: path, MaxFrameBytes: 4096})
	rec := newFlushRecorder()
	if err := c.Render(t.Context(), pageReq, noData, rec); err != nil {
		t.Fatal(err)
	}
	if rec.String() != body {
		t.Error("body differs")
	}
	if rec.flushes < 8 {
		t.Errorf("%d flushes, want one per 4 KiB chunk", rec.flushes)
	}
}

// The worker can tell a loader's redirect from a failure, so its engine
// doesn't log one.
func TestLoaderRedirectCrossesSocket(t *testing.T) {
	path := socketPath(t)
	got := make(chan error, 1)
	startWorker(t, path, renderFunc(func(ctx context.Context, _ gosolid.RenderRequest, data gosolid.DataFunc, _ io.Writer) error {
		_, err := data(ctx, 0, "k")
		got <- err
		return nil
	}), ipc.ServerConfig{})
	c := newClient(t, ipc.ClientConfig{Socket: path})
	load := func(context.Context, int, string) (any, error) { return nil, gosolid.Redirect("/login") }
	if err := c.Render(t.Context(), pageReq, load, io.Discard); err != nil {
		t.Fatal(err)
	}
	err := <-got
	var re *gosolid.RedirectError
	if !errors.As(err, &re) || gosolid.LoaderErrorCode(err) != gosolid.ErrCodeLoaderFailed {
		t.Errorf("worker got %v, want a redirect", err)
	}
}
