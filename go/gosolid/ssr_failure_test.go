package gosolid_test

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/lunarhue/gosolid/go/gosolid"
)

const searchRoutes = `{"version":1,"routes":[
  {"id":"search","path":"/search","params":[],"module":"s","layouts":[],"meta":{},
   "data":{"d0":{"capability":"length","input":{"q":{"$search":"q"}}}}}
]}`

// A query input over MaxBodyBytes is the client's fault: 413 and WARN, not
// 500 and ERROR.
func TestOversizedQueryInput(t *testing.T) {
	long := strings.Repeat("x", 100)
	uncaught := errors.New("quickjs: render failed: gosolid[GS601]: loader_failed\n    at x (ssr.js:1:2)")
	for _, tt := range []struct {
		name, target string
		rt           *parallelRuntime
		limit        int64
		loader       error
		status       int
		level, body  string
	}{
		{"SSR in bounds", "/search?q=ok", &parallelRuntime{}, 64, nil, 200, "INFO", "ok"},
		{"SSR default limit", "/search?q=" + long, &parallelRuntime{}, 0, nil, 200, "INFO", "ok"},
		{"SSR error page", "/search?q=" + long, &parallelRuntime{}, 64, nil, 413, "WARN", "ok"},
		{"SSR uncaught", "/search?q=" + long, &parallelRuntime{fail: uncaught}, 64, nil, 413, "WARN", "Request Entity Too Large\n"},
		{"SSR engine failure too", "/search?q=" + long, &parallelRuntime{fail: errors.New("out of memory")}, 64, nil, 413, "ERROR", "Request Entity Too Large\n"},
		// A loader's own decoding, such as of an upstream's answer.
		{"SSR loader's own", "/search?q=ok", &parallelRuntime{}, 64, gosolid.ErrBodyTooLarge, 500, "ERROR", "ok"},
		{"data in bounds", "/_data?path=/search?q=ok", nil, 64, nil, 200, "INFO", `"ok":true,"data":2`},
		{"data", "/_data?path=/search?q=" + long, nil, 64, nil, 200, "WARN", `"error":{"code":"loader_failed"}`},
		{"data loader's own", "/_data?path=/search?q=ok", nil, 64, gosolid.ErrBodyTooLarge, 200, "ERROR", `"error":{"code":"loader_failed"}`},
	} {
		t.Run(tt.name, func(t *testing.T) {
			var logs bytes.Buffer
			var rec recorder
			opts := []gosolid.Option{
				gosolid.WithDist(fstest.MapFS{"routes.json": {Data: []byte(searchRoutes)}}),
				gosolid.WithLogger(gosolid.LoggerConfig{Handler: slog.NewTextHandler(&logs, nil)}),
				gosolid.WithLimits(gosolid.Limits{MaxBodyBytes: tt.limit}),
				gosolid.WithRequestObserver(rec.observe),
			}
			if tt.rt != nil {
				tt.rt.calls = []string{"d0"}
				opts = append(opts, gosolid.WithRuntime(tt.rt))
			}
			app := mustNew(t, opts...)
			app.Handle("length", gosolid.NewLoader(func(_ context.Context, in struct {
				Q string `json:"q"`
			}) (int, error) {
				return len(in.Q), tt.loader
			}))
			res := tget(t, app, tt.target, "")
			ev := rec.only(t)
			if res.Code != tt.status || ev.Status != tt.status {
				t.Errorf("status = %d, event %d, want %d", res.Code, ev.Status, tt.status)
			}
			if !strings.Contains(res.Body.String(), tt.body) {
				t.Errorf("body = %q, want %q", res.Body.String(), tt.body)
			}
			if failed := ev.Err != nil; failed != (tt.level == "ERROR" && ev.Kind == gosolid.KindSSR) {
				t.Errorf("Err = %v", ev.Err)
			}
			for _, level := range []string{"WARN", "ERROR"} {
				if got := strings.Contains(logs.String(), "level="+level); got != (level == tt.level) && (tt.level != "ERROR" || level == "ERROR") {
					t.Errorf("%s logged = %v, want level %s:\n%s", level, got, tt.level, logs.String())
				}
			}
		})
	}
}

// The runtime gets an error with the code LoaderTiming reports, even from a
// loader whose own error hides that time ran out.
func TestRuntimeSeesLoaderTimeout(t *testing.T) {
	errOpaque := errors.New("driver: query interrupted")
	var got error
	rt := renderFunc(func(ctx context.Context, data gosolid.DataFunc, _ io.Writer) error {
		ctx, cancel := context.WithTimeout(ctx, time.Millisecond)
		defer cancel()
		_, got = data(ctx, 0, "d0")
		return nil
	})
	var rec recorder
	app := mustNew(t,
		gosolid.WithDist(fstest.MapFS{"routes.json": {Data: []byte(eventRoutes)}}),
		gosolid.WithRuntime(rt),
		gosolid.WithRequestObserver(rec.observe),
	)
	handle(app, "first", func(ctx context.Context) error {
		<-ctx.Done()
		return errOpaque
	})
	tget(t, app, "/page", "")
	ev := rec.only(t)
	if len(ev.Loaders) != 1 || ev.Loaders[0].ErrCode != gosolid.ErrCodeTimeout {
		t.Errorf("loaders = %+v, want timeout", ev.Loaders)
	}
	if code := gosolid.LoaderErrorCode(got); code != gosolid.ErrCodeTimeout || !errors.Is(got, errOpaque) {
		t.Errorf("runtime got %v with code %s, want timeout wrapping the loader's error", got, code)
	}
}

// renderFunc is a Runtime made of its Render method.
type renderFunc func(ctx context.Context, data gosolid.DataFunc, out io.Writer) error

func (f renderFunc) Render(ctx context.Context, _ gosolid.RenderRequest, data gosolid.DataFunc, out io.Writer) error {
	return f(ctx, data, out)
}

func (renderFunc) Close() error { return nil }

func TestObserverRenderClientLeaves(t *testing.T) {
	errTimeout := fmt.Errorf("quickjs: render timed out: %w", context.DeadlineExceeded)
	for _, tt := range []struct {
		name   string
		shell  bool
		leave  bool
		err    error // nil means the context's
		status int
		failed bool
	}{
		{"before the shell", false, true, nil, 200, false},
		{"after the shell", true, true, nil, 200, false},
		{"write fails", true, true, errors.New("quickjs: write response: broken pipe"), 200, false},
		{"render timeout", false, false, errTimeout, 500, true},
		{"render timeout after the shell", true, false, errTimeout, 200, true},
		{"client leaves after the timeout", false, true, errTimeout, 500, true},
		{"render error", false, false, errors.New("boom"), 500, true},
	} {
		t.Run(tt.name, func(t *testing.T) {
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			app := newEventApp(t, renderFunc(func(ctx context.Context, _ gosolid.DataFunc, out io.Writer) error {
				if tt.shell {
					_, _ = io.WriteString(out, "shell")
				}
				if tt.leave {
					cancel()
				}
				if tt.err != nil {
					return tt.err
				}
				return ctx.Err()
			}), nil, nil, nil)
			app.ServeHTTP(httptest.NewRecorder(), httptest.NewRequestWithContext(ctx, http.MethodHead, "/page", http.NoBody))
			ev := app.rec.only(t)
			if ev.Status != tt.status || ev.Aborted != tt.leave || (ev.Err != nil) != tt.failed {
				t.Errorf("event = %d aborted=%v %v", ev.Status, ev.Aborted, ev.Err)
			}
			if logged := strings.Contains(app.logs.String(), "level=ERROR"); logged != tt.failed {
				t.Errorf("ERROR logged = %v, want %v:\n%s", logged, tt.failed, app.logs.String())
			}
		})
	}
}

// A deadline an outer handler set is the server's, not the client leaving.
func TestObserverRenderOuterDeadline(t *testing.T) {
	app := newEventApp(t, renderFunc(func(ctx context.Context, _ gosolid.DataFunc, _ io.Writer) error {
		<-ctx.Done()
		return ctx.Err()
	}), nil, nil, nil)
	ctx, cancel := context.WithTimeout(t.Context(), time.Millisecond)
	defer cancel()
	app.ServeHTTP(httptest.NewRecorder(), httptest.NewRequestWithContext(ctx, http.MethodGet, "/page", http.NoBody))
	if ev := app.rec.only(t); ev.Status != 500 || ev.Err == nil || !strings.Contains(app.logs.String(), "gosolid: render failed") {
		t.Errorf("event = %d %v, log = %s", ev.Status, ev.Err, app.logs.String())
	}
}

func TestObserverMiddlewareClientLeaves(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	app := newEventApp(t, &scriptRuntime{}, nil, nil, func() error {
		cancel()
		return fmt.Errorf("load session: %w", context.Canceled)
	})
	app.ServeHTTP(httptest.NewRecorder(), httptest.NewRequestWithContext(ctx, http.MethodGet, "/guarded", http.NoBody))
	ev := app.rec.only(t)
	if ev.Status != 200 || !ev.Aborted || ev.Err != nil || strings.Contains(app.logs.String(), "level=ERROR") {
		t.Errorf("event = %d aborted=%v %v, log = %s", ev.Status, ev.Aborted, ev.Err, app.logs.String())
	}
}
