package gosolid_test

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/lunarhue/gosolid/go/gosolid"
)

// eventRoutes has the pages the telemetry reports: /page loads d0 and d1,
// and /guarded runs the guard middleware.
const eventRoutes = `{"version":1,"routes":[
  {"id":"page","path":"/page","params":[],"module":"p","layouts":[],"meta":{},
   "data":{"d0":{"capability":"first"},"d1":{"capability":"second"},"opt":{"capability":"first","optional":true}}},
  {"id":"items","path":"/items/{id}","params":["id"],"module":"i","layouts":[],"meta":{},"data":{}},
  {"id":"guarded","path":"/guarded","params":[],"module":"g","layouts":[],"meta":{"guard":true},"data":{}}
]}`

type eventApp struct {
	*gosolid.App
	rec  recorder
	logs bytes.Buffer
}

// newEventApp's loaders fail with first and second, and its guard is guard.
func newEventApp(t *testing.T, rt gosolid.Runtime, first, second error, guard func() error, opts ...gosolid.Option) *eventApp {
	t.Helper()
	e := &eventApp{}
	e.App = mustNew(t, append([]gosolid.Option{
		gosolid.WithDist(fstest.MapFS{"routes.json": {Data: []byte(eventRoutes)}}),
		gosolid.WithRuntime(rt),
		gosolid.WithLogger(gosolid.LoggerConfig{Handler: slog.NewTextHandler(&e.logs, nil)}),
		gosolid.WithRequestObserver(e.rec.observe),
	}, opts...)...)
	handle(e.App, "first", func(context.Context) error { return first })
	handle(e.App, "second", func(context.Context) error { return second })
	e.Use("guard", gosolid.NewMiddleware(func(context.Context, *http.Request, bool) (string, string, error) {
		if guard == nil {
			return "", "", nil
		}
		return "", "", guard()
	}))
	return e
}

func TestObserverLoaderError(t *testing.T) {
	errBoom := errors.New("quickjs: boom")
	unavailable := fmt.Errorf("db down: %w", gosolid.Status(http.StatusServiceUnavailable))
	for _, tt := range []struct {
		name          string
		rt            gosolid.Runtime
		first, second error
		status        int
		want          []error // none means a nil Err
	}{
		{"error page rendered", &parallelRuntime{calls: []string{"d0"}}, errSecret, nil, 500, []error{errSecret}},
		{"render failed too", &parallelRuntime{calls: []string{"d0"}, fail: errBoom}, errSecret, nil, 500, []error{errSecret, errBoom}},
		{"5xx status", &parallelRuntime{calls: []string{"d0"}}, unavailable, nil, 503, []error{unavailable}},
		{"not found", &parallelRuntime{calls: []string{"d0"}}, gosolid.ErrNotFound, nil, 404, nil},
		{"not found first", &parallelRuntime{calls: []string{"d0", "d1"}}, errSecret, gosolid.ErrNotFound, 404, nil},
		{"after the shell", &parallelRuntime{calls: []string{"d0"}, late: true}, errSecret, nil, 200, nil},
		{"optional", &scriptRuntime{calls: []string{"opt"}}, errSecret, nil, 200, nil},
	} {
		t.Run(tt.name, func(t *testing.T) {
			app := newEventApp(t, tt.rt, tt.first, tt.second, nil)
			res := tget(t, app, "/page", "")
			ev := app.rec.only(t)
			if res.Code != tt.status || ev.Status != tt.status {
				t.Errorf("status = %d, event %d, want %d", res.Code, ev.Status, tt.status)
			}
			if len(tt.want) == 0 && ev.Err != nil {
				t.Errorf("Err = %v, want nil", ev.Err)
			}
			for _, want := range tt.want {
				if !errors.Is(ev.Err, want) {
					t.Errorf("Err = %v, want it to wrap %v", ev.Err, want)
				}
			}
			if strings.Contains(res.Body.String(), "hunter2") {
				t.Errorf("body leaks the error: %s", res.Body.String())
			}
		})
	}
}

func TestObserverLoaderRedirect(t *testing.T) {
	const sso = "https://sso.example/login"
	for _, tt := range []struct {
		name     string
		rt       *parallelRuntime
		redirect error
		status   int
		location string
		code     gosolid.ErrorCode
		failed   bool // Err is set and an ERROR logged
	}{
		{"redirect", &parallelRuntime{calls: []string{"d0"}}, gosolid.Redirect("/other"), 302, "/other", "", false},
		{"external", &parallelRuntime{calls: []string{"d0"}}, gosolid.ExternalRedirect(sso), 302, sso, "", false},
		{"render stops", &parallelRuntime{calls: []string{"d0"}, fail: errors.New("quickjs: render failed: loader_failed\n    at x (ssr.js:1:2)")}, gosolid.Redirect("/other"), 302, "/other", "", false},
		{"router error in a worker", &parallelRuntime{calls: []string{"d0"}, fail: errors.New("ipc: worker: quickjs: render failed: gosolid[GS601]: loader_failed\n    at x")}, gosolid.Redirect("/other"), 302, "/other", "", false},
		{"runtime returns it", &parallelRuntime{calls: []string{"d0"}, fail: fmt.Errorf("load: %w", gosolid.Redirect("/other"))}, gosolid.Redirect("/other"), 302, "/other", "", false},
		{"out of memory", &parallelRuntime{calls: []string{"d0"}, fail: errors.New("quickjs: render failed: out of memory\n    at loader_failed")}, gosolid.Redirect("/other"), 302, "/other", "", true},
		{"lost worker", &parallelRuntime{calls: []string{"d0"}, fail: fmt.Errorf("ipc: read from worker: %w", io.ErrUnexpectedEOF)}, gosolid.Redirect("/other"), 302, "/other", "", true},
		{"render times out", &parallelRuntime{calls: []string{"d0"}, fail: context.DeadlineExceeded}, gosolid.Redirect("/other"), 302, "/other", "", true},
		{"after the shell", &parallelRuntime{calls: []string{"d0"}, late: true}, gosolid.Redirect("/other"), 200, "", gosolid.ErrCodeLoaderFailed, false},
		{"unsafe", &parallelRuntime{calls: []string{"d0"}}, &gosolid.RedirectError{Location: "//evil.example"}, 500, "", gosolid.ErrCodeLoaderFailed, true},
	} {
		t.Run(tt.name, func(t *testing.T) {
			app := newEventApp(t, tt.rt, tt.redirect, nil, nil)
			res := tget(t, app, "/page", "")
			ev := app.rec.only(t)
			if res.Code != tt.status || ev.Status != tt.status {
				t.Errorf("status = %d, event %d, want %d", res.Code, ev.Status, tt.status)
			}
			if got := res.Header().Get("Location"); got != tt.location || ev.Redirect != tt.location {
				t.Errorf("Location = %q, event %q, want %q", got, ev.Redirect, tt.location)
			}
			if ev.BlockedBy != "" {
				t.Errorf("BlockedBy = %q for a loader's redirect", ev.BlockedBy)
			}
			if len(ev.Loaders) != 1 || ev.Loaders[0].OK || ev.Loaders[0].ErrCode != tt.code {
				t.Errorf("loaders = %+v, want code %q", ev.Loaders, tt.code)
			}
			if failed := ev.Err != nil; failed != tt.failed {
				t.Errorf("Err = %v, want one: %v", ev.Err, tt.failed)
			}
			if logged := strings.Contains(app.logs.String(), "level=ERROR"); logged != tt.failed {
				t.Errorf("ERROR logged = %v, want %v:\n%s", logged, tt.failed, app.logs.String())
			}
		})
	}
}

// errRuntime hands the error of d0 to got, after a shell when late is set.
type errRuntime struct {
	late bool
	got  error
}

func (e *errRuntime) Render(ctx context.Context, _ gosolid.RenderRequest, data gosolid.DataFunc, out io.Writer) error {
	if e.late {
		_, _ = io.WriteString(out, "shell")
	}
	_, e.got = data(ctx, 0, "d0")
	return nil
}

func (*errRuntime) Close() error { return nil }

// A runtime tells a redirect the response makes from one that came too late,
// which it logs as a failure.
func TestRuntimeSeesLoaderRedirect(t *testing.T) {
	for _, late := range []bool{false, true} {
		rt := &errRuntime{late: late}
		tget(t, newEventApp(t, rt, gosolid.Redirect("/other"), nil, nil), "/page", "")
		var re *gosolid.RedirectError
		if rt.got == nil || errors.As(rt.got, &re) == late {
			t.Errorf("late=%v: runtime got %v", late, rt.got)
		}
	}
}

func TestObserverPathHasNoQuery(t *testing.T) {
	for target, want := range map[string]string{
		"/items/a?status=open&token=synthetic":                     "/items/a",
		"/_data?path=/items/a":                                     "/items/a",
		"/_data?path=/items/a?status=open":                         "/items/a",
		"/_data?path=%2Fitems%2Fa%3Fstatus%3Dopen%26token%3Dsynth": "/items/a",
		"/_data?path=%2Fitems%2Fa%252Fb%3Fq%3D1":                   "/items/a%2Fb",
		"/_data?path=/nope?q=1":                                    "/nope",
		"/_data?path=/items/a?q=%2523frag":                         "/items/a",
	} {
		app := newEventApp(t, &scriptRuntime{}, nil, nil, nil)
		tget(t, app, target, "")
		if ev := app.rec.only(t); ev.Path != want {
			t.Errorf("%s: Path = %q, want %q", target, ev.Path, want)
		}
		if !strings.Contains(app.logs.String(), "path="+want+" ") {
			t.Errorf("%s: log = %s", target, app.logs.String())
		}
	}

	// The record of a failed chain leaves the query out too.
	app := newEventApp(t, &scriptRuntime{}, nil, nil, func() error { return errSecret })
	tget(t, app, "/_data?path=/guarded?token=synthetic", "")
	if logs := app.logs.String(); !strings.Contains(logs, "middleware chain failed") || strings.Contains(logs, "synthetic") {
		t.Errorf("log = %s", logs)
	}
}

// servePanic calls h and returns what it panicked with.
func servePanic(t *testing.T, h http.Handler, w http.ResponseWriter, target string) (p any) {
	t.Helper()
	defer func() { p = recover() }()
	h.ServeHTTP(w, httptest.NewRequestWithContext(t.Context(), http.MethodGet, target, http.NoBody))
	return nil
}

func TestObserverPanic(t *testing.T) {
	errPanic := errors.New("nil map")
	for _, tt := range []struct {
		name, target, kind string
		value              any
		before             func(w http.ResponseWriter)
		status             int
		level              string
	}{
		{"LogMiddleware", "/api", gosolid.KindHTTP, "boom", nil, 500, "ERROR"},
		{"SSR", "/guarded", gosolid.KindSSR, "boom", nil, 500, "ERROR"},
		{"data", "/_data?path=/guarded", gosolid.KindData, "boom", nil, 500, "ERROR"},
		{"error value", "/api", gosolid.KindHTTP, errPanic, nil, 500, "ERROR"},
		{"abort", "/api", gosolid.KindHTTP, http.ErrAbortHandler, nil, 500, "ERROR"},
		{"after a status", "/api", gosolid.KindHTTP, "boom", func(w http.ResponseWriter) { w.WriteHeader(http.StatusAccepted) }, 202, "INFO"},
		{"after a body", "/api", gosolid.KindHTTP, "boom", func(w http.ResponseWriter) { _, _ = io.WriteString(w, "part") }, 200, "INFO"},
		{"after a flush", "/api", gosolid.KindHTTP, "boom", func(w http.ResponseWriter) { _ = http.NewResponseController(w).Flush() }, 200, "INFO"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			app := newEventApp(t, &scriptRuntime{}, nil, nil, func() error { panic(tt.value) })
			mux := http.NewServeMux()
			mux.Handle("/", app)
			mux.HandleFunc("/api", func(w http.ResponseWriter, _ *http.Request) {
				if tt.before != nil {
					tt.before(w)
				}
				panic(tt.value)
			})
			// The App reports its own requests with and without LogMiddleware.
			handlers := map[string]http.Handler{"wrapped": app.LogMiddleware(mux)}
			if tt.kind != gosolid.KindHTTP {
				handlers["bare"] = app
			}
			for name, h := range handlers {
				app.logs.Reset()
				if p := servePanic(t, h, httptest.NewRecorder(), tt.target); p != tt.value {
					t.Errorf("%s: panicked with %v, want %v", name, p, tt.value)
				}
				ev := app.rec.only(t)
				if ev.Kind != tt.kind || ev.Status != tt.status {
					t.Errorf("%s: kind, status = %s %d, want %s %d", name, ev.Kind, ev.Status, tt.kind, tt.status)
				}
				if ev.Err == nil || ev.Err.Error() != fmt.Sprintf("panic: %v", tt.value) {
					t.Errorf("%s: Err = %v", name, ev.Err)
				}
				if err, ok := tt.value.(error); ok && !errors.Is(ev.Err, err) {
					t.Errorf("%s: Err = %v doesn't wrap the panic's error", name, ev.Err)
				}
				if logs := app.logs.String(); !strings.Contains(logs, "level="+tt.level+" msg=request") {
					t.Errorf("%s: log = %s", name, logs)
				}
			}
		})
	}
}

// An observer that panics too doesn't replace the handler's panic.
func TestObserverPanicKeepsHandlerPanic(t *testing.T) {
	app := mustNew(t, gosolid.WithRequestObserver(func(context.Context, gosolid.RequestEvent) { panic("observer") }))
	h := app.LogMiddleware(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { panic("handler") }))
	if p := servePanic(t, h, httptest.NewRecorder(), "/"); p != "handler" {
		t.Errorf("panicked with %v, want the handler's value", p)
	}
}

// Over a real connection the client still gets no response.
func TestPanicClosesConnection(t *testing.T) {
	app := newEventApp(t, &scriptRuntime{}, nil, nil, func() error { panic(http.ErrAbortHandler) })
	srv := httptest.NewServer(app)
	conn, err := (&net.Dialer{}).DialContext(t.Context(), "tcp", srv.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = conn.Close() }()
	if _, err := io.WriteString(conn, "GET /guarded HTTP/1.1\r\nHost: x\r\n\r\n"); err != nil {
		t.Fatal(err)
	}
	if b, err := io.ReadAll(conn); err != nil || len(b) != 0 {
		t.Errorf("client read %q, %v, want EOF", b, err)
	}
	srv.Close()
	if ev := app.rec.only(t); ev.Status != http.StatusInternalServerError || !errors.Is(ev.Err, http.ErrAbortHandler) {
		t.Errorf("event = %d %v", ev.Status, ev.Err)
	}
}

// proxyStream serves an event stream through a [gosolid.WithProxy] rule on a
// real server and reads its first event. The upstream then runs rest. It
// returns the rest of the body, with a way to cancel the client.
func proxyStream(t *testing.T, rest func(r *http.Request)) (app *eventApp, srv *httptest.Server, body *bufio.Reader, cancel func()) {
	t.Helper()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(w, "data: one\n")
		_ = http.NewResponseController(w).Flush()
		rest(r)
	}))
	t.Cleanup(upstream.Close)
	app = newEventApp(t, &scriptRuntime{}, nil, nil, nil, gosolid.WithProxy("/events", upstream.URL))
	srv = httptest.NewServer(app)
	t.Cleanup(srv.Close)
	ctx, stop := context.WithCancel(t.Context())
	t.Cleanup(stop)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, srv.URL+"/events", http.NoBody)
	if err != nil {
		t.Fatal(err)
	}
	res, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = res.Body.Close() })
	body = bufio.NewReader(res.Body)
	if line, err := body.ReadString('\n'); err != nil || line != "data: one\n" {
		t.Fatalf("first event = %q, %v", line, err)
	}
	return app, srv, body, stop
}

func TestObserverProxyClientLeaves(t *testing.T) {
	app, srv, _, cancel := proxyStream(t, func(r *http.Request) { <-r.Context().Done() })
	cancel()
	srv.Close() // waits for the handler
	ev := app.rec.only(t)
	if ev.Kind != gosolid.KindHTTP || ev.Status != http.StatusOK || !ev.Aborted || ev.Err != nil {
		t.Errorf("event = %+v, want an aborted 200 without Err", ev)
	}
	if logs := app.logs.String(); !strings.Contains(logs, "aborted=true") || strings.Contains(logs, "err=") {
		t.Errorf("log = %s", logs)
	}
}

func TestObserverProxyUpstreamBreaksOff(t *testing.T) {
	app, srv, body, _ := proxyStream(t, func(*http.Request) { panic(http.ErrAbortHandler) })
	// The panic went on, so net/http cut the client's response off too.
	if _, err := io.ReadAll(body); !errors.Is(err, io.ErrUnexpectedEOF) {
		t.Errorf("client read ended with %v, want an unexpected EOF", err)
	}
	srv.Close()
	ev := app.rec.only(t)
	if ev.Status != http.StatusOK || !errors.Is(ev.Err, http.ErrAbortHandler) {
		t.Errorf("event = %d %v, want 200 with the abort", ev.Status, ev.Err)
	}
}

// Only an abort after a write is the client's doing.
func TestObserverPanicAfterCancel(t *testing.T) {
	for _, tt := range []struct {
		name   string
		value  any
		write  bool
		status int
		err    bool
	}{
		{"abort mid-stream", http.ErrAbortHandler, true, 200, false},
		{"abort before a write", http.ErrAbortHandler, false, 500, true},
		{"bug mid-stream", "boom", true, 200, true},
	} {
		t.Run(tt.name, func(t *testing.T) {
			app := newEventApp(t, &scriptRuntime{}, nil, nil, nil)
			ctx, cancel := context.WithCancel(t.Context())
			h := app.LogMiddleware(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				if tt.write {
					_, _ = io.WriteString(w, "part")
				}
				cancel()
				panic(tt.value)
			}))
			func() {
				defer func() {
					if p := recover(); p != tt.value {
						t.Errorf("panicked with %v, want %v", p, tt.value)
					}
				}()
				h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequestWithContext(ctx, http.MethodGet, "/", http.NoBody))
			}()
			if ev := app.rec.only(t); ev.Status != tt.status || !ev.Aborted || (ev.Err != nil) != tt.err {
				t.Errorf("event = %d aborted=%v %v", ev.Status, ev.Aborted, ev.Err)
			}
		})
	}
}
