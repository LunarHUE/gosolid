package gosolid_test

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"sync"
	"testing"
	"testing/fstest"
	"time"

	"github.com/lunarhue/gosolid/go/gosolid"
)

const telemetryRoutes = `{"version":1,"routes":[
  {"id":"machine","path":"/machines/{id}","params":["id"],"module":"m","layouts":[],
   "meta":{"auth":{"session":"required"}},
   "data":{"summary":{"capability":"machine.get","input":{"id":{"$param":"id"}}}}},
  {"id":"admin","path":"/admin","params":[],"module":"a","layouts":[],
   "meta":{"auth":{"session":"forbidden"}},"data":{}}
]}`

// streamRuntime writes a shell, flushes, waits and writes the rest, the
// way a streaming render does. It calls machine.get before the shell.
type streamRuntime struct{ wait time.Duration }

func (s streamRuntime) Render(ctx context.Context, _ gosolid.RenderRequest, loader gosolid.LoaderFunc, out io.Writer) error {
	if _, err := loader(ctx, "machine.get", json.RawMessage(`{"id":"m1"}`)); err != nil {
		return err
	}
	if _, err := io.WriteString(out, "<html>shell"); err != nil {
		return err
	}
	if f, ok := out.(http.Flusher); ok {
		f.Flush()
	}
	time.Sleep(s.wait)
	_, err := io.WriteString(out, "rest</html>")
	return err
}

func (streamRuntime) Close() error { return nil }

// recorder collects request events.
type recorder struct {
	mu     sync.Mutex
	events []gosolid.RequestEvent
}

func (r *recorder) observe(_ context.Context, ev gosolid.RequestEvent) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.events = append(r.events, ev)
}

func (r *recorder) only(t *testing.T) gosolid.RequestEvent {
	t.Helper()
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(r.events) != 1 {
		t.Fatalf("got %d events, want 1: %+v", len(r.events), r.events)
	}
	ev := r.events[0]
	r.events = nil
	return ev
}

func newTelemetryApp(t *testing.T, opts ...gosolid.Option) *gosolid.App {
	t.Helper()
	webFS := fstest.MapFS{
		"routes.json":      {Data: []byte(telemetryRoutes)},
		"client/client.js": {Data: []byte("console.log(1)")},
	}
	opts = append([]gosolid.Option{
		gosolid.WithLogger(gosolid.LoggerConfig{Handler: slog.DiscardHandler}),
		gosolid.WithRuntime(streamRuntime{wait: 5 * time.Millisecond}),
	}, opts...)
	app := mustNew(t, append([]gosolid.Option{gosolid.WithDist(webFS)}, opts...)...)
	app.Use("auth", authMW)
	app.Handle("machine.get", gosolid.NewLoader(func(_ context.Context, in machineInput) (machine, error) {
		time.Sleep(time.Millisecond)
		return machine{ID: in.ID, Online: true}, nil
	}))
	return app
}

func tget(t *testing.T, h http.Handler, target, user string) *httptest.ResponseRecorder {
	t.Helper()
	rec := httptest.NewRecorder()
	r := httptest.NewRequestWithContext(t.Context(), http.MethodGet, target, http.NoBody)
	if user != "" {
		r.Header.Set("X-User", user)
	}
	h.ServeHTTP(rec, r)
	return rec
}

func TestObserverSSR(t *testing.T) {
	var rec recorder
	app := newTelemetryApp(t, gosolid.WithRequestObserver(rec.observe))
	res := tget(t, app, "/machines/m1", "ada")
	if res.Code != http.StatusOK {
		t.Fatalf("status %d", res.Code)
	}
	ev := rec.only(t)
	if ev.Kind != gosolid.KindSSR || ev.Method != http.MethodGet || ev.Path != "/machines/m1" {
		t.Errorf("kind, method, path = %q %q %q", ev.Kind, ev.Method, ev.Path)
	}
	if ev.RouteID != "machine" || ev.Pattern != "/machines/{id}" {
		t.Errorf("route = %q %q", ev.RouteID, ev.Pattern)
	}
	if ev.Status != http.StatusOK || ev.Bytes != int64(res.Body.Len()) {
		t.Errorf("status, bytes = %d %d, want 200 %d", ev.Status, ev.Bytes, res.Body.Len())
	}
	if ev.Shell <= 0 || ev.Render < ev.Shell+5*time.Millisecond || ev.Total < ev.Render {
		t.Errorf("shell %v, render %v, total %v", ev.Shell, ev.Render, ev.Total)
	}
	if ev.Compile != 0 {
		t.Errorf("compile = %v outside dev mode", ev.Compile)
	}
	if len(ev.MiddlewareSteps) != 1 || ev.MiddlewareSteps[0].Name != "auth" || ev.MiddlewareSteps[0].Outcome != gosolid.StepNext {
		t.Errorf("steps = %+v", ev.MiddlewareSteps)
	}
	if len(ev.Loaders) != 1 || ev.Loaders[0].Capability != "machine.get" || !ev.Loaders[0].OK || ev.Loaders[0].Duration < time.Millisecond {
		t.Errorf("loaders = %+v", ev.Loaders)
	}
	if ev.Redirect != "" || ev.BlockedBy != "" || ev.Aborted || ev.Err != nil {
		t.Errorf("unexpected stop: %+v", ev)
	}
}

func TestObserverSSRRedirect(t *testing.T) {
	var rec recorder
	app := newTelemetryApp(t, gosolid.WithRequestObserver(rec.observe))
	if res := tget(t, app, "/machines/m1", ""); res.Code != http.StatusFound {
		t.Fatalf("status %d", res.Code)
	}
	ev := rec.only(t)
	if ev.Status != http.StatusFound || ev.Redirect != "/login?next=/machines/m1" || ev.BlockedBy != "auth" {
		t.Errorf("status, redirect, blocked = %d %q %q", ev.Status, ev.Redirect, ev.BlockedBy)
	}
	if ev.Render != 0 || len(ev.Loaders) != 0 {
		t.Errorf("render %v, loaders %+v after a stop", ev.Render, ev.Loaders)
	}
	if s := ev.MiddlewareSteps; len(s) != 1 || s[0].Outcome != gosolid.StepRedirect || s[0].Location != ev.Redirect {
		t.Errorf("steps = %+v", s)
	}
}

func TestObserverData(t *testing.T) {
	var rec recorder
	app := newTelemetryApp(t, gosolid.WithRequestObserver(rec.observe))
	if res := tget(t, app, "/_data?path=/machines/m2", "ada"); res.Code != http.StatusOK {
		t.Fatalf("status %d", res.Code)
	}
	ev := rec.only(t)
	if ev.Kind != gosolid.KindData || ev.Path != "/machines/m2" || ev.RouteID != "machine" || ev.Status != http.StatusOK {
		t.Errorf("event = %+v", ev)
	}
	if s := ev.MiddlewareSteps; len(s) != 1 || s[0].Name != "auth" || s[0].Outcome != gosolid.StepNext || ev.Middleware < s[0].Duration {
		t.Errorf("middleware %v, steps %+v", ev.Middleware, s)
	}
	want := gosolid.LoaderTiming{Key: "summary", Capability: "machine.get", OK: true}
	if len(ev.Loaders) != 1 {
		t.Fatalf("loaders = %+v", ev.Loaders)
	}
	got := ev.Loaders[0]
	if got.Duration < time.Millisecond || ev.Data < got.Duration {
		t.Errorf("loader %v, data %v", got.Duration, ev.Data)
	}
	got.Duration = 0
	if got != want {
		t.Errorf("loader = %+v, want %+v", got, want)
	}
}

func TestObserverDataStops(t *testing.T) {
	var rec recorder
	app := newTelemetryApp(t, gosolid.WithRequestObserver(rec.observe))

	tget(t, app, "/_data?path=/admin", "")
	ev := rec.only(t)
	if ev.Status != http.StatusForbidden || ev.BlockedBy != "auth" || ev.Data != 0 {
		t.Errorf("403: %+v", ev)
	}
	if s := ev.MiddlewareSteps; len(s) != 1 || s[0].Outcome != gosolid.StepStatus || s[0].Status != http.StatusForbidden {
		t.Errorf("403 steps = %+v", s)
	}

	tget(t, app, "/_data?path=/machines/m1", "")
	ev = rec.only(t)
	if ev.Status != http.StatusFound || ev.Redirect != "/login?next=/machines/m1" || ev.BlockedBy != "auth" {
		t.Errorf("redirect: %+v", ev)
	}
}

func TestObserverAsset(t *testing.T) {
	var rec recorder
	app := newTelemetryApp(t, gosolid.WithRequestObserver(rec.observe))
	tget(t, app, "/_client/client.js", "")
	ev := rec.only(t)
	if ev.Kind != gosolid.KindAsset || ev.Path != "/_client/client.js" || ev.Status != http.StatusOK || ev.Bytes != int64(len("console.log(1)")) {
		t.Errorf("event = %+v", ev)
	}
	tget(t, app, "/_client/missing.js", "")
	if ev := rec.only(t); ev.Status != http.StatusNotFound {
		t.Errorf("missing asset status = %d", ev.Status)
	}
}

func TestLogMiddleware(t *testing.T) {
	var rec recorder
	app := newTelemetryApp(t, gosolid.WithRequestObserver(rec.observe))
	mux := http.NewServeMux()
	mux.HandleFunc("/api/ping", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusCreated)
		_, _ = io.WriteString(w, "pong")
	})
	mux.Handle("/", app)
	h := app.LogMiddleware(mux)

	tget(t, h, "/api/ping", "")
	ev := rec.only(t)
	if ev.Kind != gosolid.KindHTTP || ev.Path != "/api/ping" || ev.Status != http.StatusCreated || ev.Bytes != 4 {
		t.Errorf("api event = %+v", ev)
	}

	// A request the App serves is reported once, as the App's kind.
	tget(t, h, "/admin", "")
	if ev := rec.only(t); ev.Kind != gosolid.KindSSR || ev.Status != http.StatusForbidden {
		t.Errorf("app event = %+v", ev)
	}
}

func TestRequestLogJSON(t *testing.T) {
	var buf bytes.Buffer
	app := newTelemetryApp(t, gosolid.WithLogger(gosolid.LoggerConfig{Handler: slog.NewJSONHandler(&buf, nil)}), gosolid.WithRequestLog(true))
	tget(t, app, "/_data?path=/admin", "")
	line := buf.String()
	if strings.Count(line, "\n") != 1 || strings.Contains(line, "\x1b") {
		t.Fatalf("want one plain line, got %q", line)
	}
	var rec map[string]any
	if err := json.Unmarshal([]byte(line), &rec); err != nil {
		t.Fatal(err)
	}
	for k, want := range map[string]any{"msg": gosolid.RequestLogMessage, "level": "WARN", "kind": "data", "path": "/admin", "status": 403.0, "pattern": "/admin", "blocked_by": "auth"} {
		if rec[k] != want {
			t.Errorf("%s = %v, want %v", k, rec[k], want)
		}
	}
	if _, ok := rec["total_ms"].(float64); !ok {
		t.Errorf("total_ms = %v", rec["total_ms"])
	}
}

func TestRequestLogWithLogger(t *testing.T) {
	for _, tc := range []struct {
		name string
		opts func(h slog.Handler) []gosolid.Option
		want bool
	}{
		{"on by default", func(h slog.Handler) []gosolid.Option {
			return []gosolid.Option{gosolid.WithLogger(gosolid.LoggerConfig{Handler: h})}
		}, true},
		{"DisableRequestLogs", func(h slog.Handler) []gosolid.Option {
			return []gosolid.Option{gosolid.WithLogger(gosolid.LoggerConfig{Handler: h, DisableRequestLogs: true})}
		}, false},
		{"WithRequestLog wins", func(h slog.Handler) []gosolid.Option {
			return []gosolid.Option{gosolid.WithRequestLog(false), gosolid.WithLogger(gosolid.LoggerConfig{Handler: h})}
		}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var buf bytes.Buffer
			var rec recorder
			opts := append(tc.opts(slog.NewTextHandler(&buf, nil)), gosolid.WithRequestObserver(rec.observe))
			app := newTelemetryApp(t, opts...)
			tget(t, app, "/machines/m1", "ada")
			if got := strings.Contains(buf.String(), "msg=request"); got != tc.want {
				t.Errorf("request logged = %v, want %v: %q", got, tc.want, buf.String())
			}
			// The request log runs next to observers, not instead of them.
			if ev := rec.only(t); ev.Path != "/machines/m1" {
				t.Errorf("observer got %+v", ev)
			}
		})
	}
}

func TestLogger(t *testing.T) {
	if mustNew(t).Logger() != slog.Default() {
		t.Error("Logger() without WithLogger is not slog.Default()")
	}
	var buf bytes.Buffer
	app := mustNew(t, gosolid.WithLogger(gosolid.LoggerConfig{Handler: slog.NewTextHandler(&buf, nil)}))
	app.Logger().Info("hello")
	if !strings.Contains(buf.String(), "msg=hello") {
		t.Errorf("Logger() wrote %q", buf.String())
	}
	if (*gosolid.App)(nil).Logger() != slog.Default() {
		t.Error("nil App's Logger() is not slog.Default()")
	}
}

// devLog serves target through an app logging to a dev handler and returns
// what it wrote.
func devLog(t *testing.T, opts gosolid.DevLogOptions, target, user string) string {
	t.Helper()
	var buf bytes.Buffer
	app := newTelemetryApp(t, gosolid.WithLogger(gosolid.LoggerConfig{Handler: gosolid.NewDevHandler(&buf, opts)}), gosolid.WithRequestLog(true))
	tget(t, app, target, user)
	return buf.String()
}

func TestDevHandlerTimings(t *testing.T) {
	t.Setenv("GOSOLID_LOG_FORMAT", "")
	t.Setenv("GOSOLID_LOG_TIMINGS", "")
	for _, tc := range []struct {
		timings, target, user string
		want                  string
	}{
		{gosolid.TimingsSummary, "/_data?path=/machines/m2", "ada", `^  http  DATA  /machines/m2   200 in \d+ms +\(auth: \d+ms, data: \d+ms\)\n$`},
		{"", "/_data?path=/machines/m2", "ada", `^  http  DATA  /machines/m2   200 in \d+ms +\(auth: \d+ms, data: \d+ms\)\n$`},
		{gosolid.TimingsRender, "/_data?path=/machines/m2", "ada", `^  http  DATA  /machines/m2   200 in \d+ms +\(data: \d+ms\)\n$`},
		{gosolid.TimingsDetailed, "/_data?path=/machines/m2", "ada", `^  http  DATA  /machines/m2   200 in \d+ms +\(auth: \d+ms, summary: \d+ms, data: \d+ms\)\n$`},
		{gosolid.TimingsOff, "/_data?path=/machines/m2", "ada", `^  http  DATA  /machines/m2   200 in \d+ms\n$`},
		{gosolid.TimingsSummary, "/machines/m1", "ada", `^  http  GET   /machines/m1   200 in \d+ms +\(auth: \d+ms, shell: \d+ms, render: \d+ms\)\n$`},
		{gosolid.TimingsSummary, "/_data?path=/admin", "", `^  http  DATA  /admin         403 in \d+ms +\(auth: 403\)\n$`},
		{gosolid.TimingsRender, "/machines/m1", "", `^  http  GET   /machines/m1   302 in \d+ms +\(auth: -> /login\?next=/machines/m1\)\n$`},
		{gosolid.TimingsSummary, "/_client/client.js", "", `^$`},
	} {
		got := devLog(t, gosolid.DevLogOptions{Timings: tc.timings, Color: gosolid.ColorNever}, tc.target, tc.user)
		if !regexp.MustCompile(tc.want).MatchString(got) {
			t.Errorf("%s %s: got %q, want %s", tc.timings, tc.target, got, tc.want)
		}
	}
}

func TestDevHandlerAssets(t *testing.T) {
	got := devLog(t, gosolid.DevLogOptions{Assets: true, Color: gosolid.ColorNever}, "/_client/client.js", "")
	if !strings.HasPrefix(got, "  http  GET   /_client/client.js 200 in ") {
		t.Errorf("got %q", got)
	}
}

func TestDevHandlerTimingsEnv(t *testing.T) {
	t.Setenv("GOSOLID_LOG_TIMINGS", gosolid.TimingsOff)
	got := devLog(t, gosolid.DevLogOptions{Timings: gosolid.TimingsDetailed, Color: gosolid.ColorNever}, "/_data?path=/machines/m2", "ada")
	if strings.Contains(got, "(") {
		t.Errorf("GOSOLID_LOG_TIMINGS=off still shows timings: %q", got)
	}
}

func TestDevHandlerColor(t *testing.T) {
	t.Setenv("NO_COLOR", "")
	if got := devLog(t, gosolid.DevLogOptions{Color: gosolid.ColorAlways}, "/machines/m1", "ada"); !strings.Contains(got, "\x1b[32m200\x1b[0m") {
		t.Errorf("ColorAlways: %q", got)
	}
	if got := devLog(t, gosolid.DevLogOptions{}, "/machines/m1", "ada"); strings.Contains(got, "\x1b") {
		t.Errorf("ColorAuto on a buffer: %q", got)
	}
	t.Setenv("NO_COLOR", "1")
	if got := devLog(t, gosolid.DevLogOptions{Color: gosolid.ColorAlways}, "/machines/m1", "ada"); strings.Contains(got, "\x1b") {
		t.Errorf("NO_COLOR: %q", got)
	}
}

func TestDevHandlerJSON(t *testing.T) {
	t.Setenv("GOSOLID_LOG_FORMAT", "json")
	got := devLog(t, gosolid.DevLogOptions{Color: gosolid.ColorAlways}, "/_data?path=/machines/m2", "ada")
	var rec struct {
		Msg        string `json:"msg"`
		Kind       string `json:"kind"`
		Middleware []struct {
			Name    string `json:"name"`
			Outcome string `json:"outcome"`
		} `json:"middleware"`
		Loaders []struct {
			Key string `json:"key"`
			OK  bool   `json:"ok"`
		} `json:"loaders"`
	}
	if strings.Count(got, "\n") != 1 || strings.Contains(got, "\x1b") {
		t.Fatalf("want one plain JSON line, got %q", got)
	}
	if err := json.Unmarshal([]byte(got), &rec); err != nil {
		t.Fatal(err)
	}
	if rec.Msg != "request" || rec.Kind != "data" || len(rec.Middleware) != 1 || rec.Middleware[0].Outcome != "next" || len(rec.Loaders) != 1 || !rec.Loaders[0].OK {
		t.Errorf("record = %+v", rec)
	}
}

func TestDevHandlerPlainRecords(t *testing.T) {
	var buf bytes.Buffer
	l := slog.New(gosolid.NewDevHandler(&buf, gosolid.DevLogOptions{Color: gosolid.ColorNever})).With("app", "demo").WithGroup("db")
	l.Warn("slow query", "ms", 12, "sql", "select 1")
	if got, want := buf.String(), "  go    WARN  slow query  app=demo db.ms=12 db.sql=\"select 1\"\n"; got != want {
		t.Errorf("got %q, want %q", got, want)
	}
}

func TestDevHandlerSources(t *testing.T) {
	t.Setenv("GOSOLID_LOG_FORMAT", "")
	var buf bytes.Buffer
	l := slog.New(gosolid.NewDevHandler(&buf, gosolid.DevLogOptions{Color: gosolid.ColorNever}))
	l.Info("listening", "addr", "http://127.0.0.1:8080", "build", "dev")
	l.Error("boom")
	l.Info(gosolid.SSRReadyMessage, "routes", 6, "ms", 99.2)
	l.Info(gosolid.SSRReadyMessage, "route", "/machines/[id]", "routes", 1, "ms", 41.0)
	l.Info("js console", "message", "hello world", "source", "ssr")
	l.With("source", "ssr").Warn("js console", "message", "deprecated prop used")
	l.Info("loader failed", "source", "ssr", "key", "summary")
	want := strings.Join([]string{
		"  go    INFO  listening  addr=http://127.0.0.1:8080 build=dev",
		"  go    ERROR boom",
		"  ssr   ✓ ready 6 routes in 99ms",
		"  ssr   ✓ ready /machines/[id] in 41ms",
		"  ssr   LOG   hello world",
		"  ssr   WARN  deprecated prop used",
		"  ssr   LOG   loader failed  key=summary",
		"",
	}, "\n")
	if got := buf.String(); got != want {
		t.Errorf("got\n%s\nwant\n%s", got, want)
	}
}

func TestDevHandlerBadgeColors(t *testing.T) {
	t.Setenv("GOSOLID_LOG_FORMAT", "")
	t.Setenv("NO_COLOR", "")
	var buf bytes.Buffer
	l := slog.New(gosolid.NewDevHandler(&buf, gosolid.DevLogOptions{Color: gosolid.ColorAlways}))
	l.Warn("slow")
	l.Info("js console", "message", "hi", "source", "ssr")
	for _, want := range []string{"  \x1b[34mgo\x1b[0m    \x1b[33mWARN\x1b[0m  slow\n", "  \x1b[35mssr\x1b[0m   \x1b[2mLOG\x1b[0m   hi\n"} {
		if !strings.Contains(buf.String(), want) {
			t.Errorf("got %q, want it to contain %q", buf.String(), want)
		}
	}
	if got := devLog(t, gosolid.DevLogOptions{Color: gosolid.ColorAlways}, "/machines/m1", ""); !strings.HasPrefix(got, "  \x1b[33mhttp\x1b[0m") {
		t.Errorf("a redirect's badge isn't yellow: %q", got)
	}
}
