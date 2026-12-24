package gosolid_test

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"testing/fstest"

	"github.com/lunarhue/gosolid/go/gosolid"
)

// failureRoutes has a required and an optional key on the page, a layout
// key, and a not-found page with data of its own.
const failureRoutes = `{"version":1,"routes":[
  {"id":"item","path":"/items/{id}","params":["id"],"module":"i","layouts":["l"],"meta":{},
   "data":{"$layout[0].org":{"capability":"org"},
           "item":{"capability":"item"},
           "extra":{"capability":"extra","optional":true}}},
  {"id":"other","path":"/other","params":[],"module":"o","layouts":[],"meta":{},"data":{"side":{"capability":"side"}}},
  {"id":"not-found","path":"/404","params":[],"module":"nf","layouts":[],"meta":{},"data":{"popular":{"capability":"popular"}}}
]}`

// failureApp returns an app whose loaders fail with fails[name], and whose
// runtime loads calls, as scriptRuntime takes them, before it writes.
func failureApp(t *testing.T, fails map[string]error, calls ...string) *gosolid.App {
	t.Helper()
	rt := &holdRuntime{scriptRuntime{calls: calls}}
	app := mustNew(t, gosolid.WithDist(fstest.MapFS{"routes.json": {Data: []byte(failureRoutes)}}), gosolid.WithRuntime(rt))
	for _, name := range []string{"org", "item", "extra", "side", "popular"} {
		app.Handle(name, gosolid.NewLoaderNoInput(func(context.Context) (string, error) { return name, fails[name] }))
	}
	return app
}

var errSecret = errors.New("db password is hunter2")

// holdRuntime loads every key before it writes, as a shell that waits does.
type holdRuntime struct{ scriptRuntime }

func (h *holdRuntime) Render(ctx context.Context, req gosolid.RenderRequest, data gosolid.DataFunc, out io.Writer) error {
	var b bytes.Buffer
	if err := h.scriptRuntime.Render(ctx, req, data, &b); err != nil {
		return err
	}
	_, err := out.Write(b.Bytes())
	return err
}

func TestRequiredLoaderStatus(t *testing.T) {
	gone := gosolid.Status(http.StatusGone)
	for _, tt := range []struct {
		name  string
		fails map[string]error
		want  int
	}{
		{"all load", nil, http.StatusOK},
		{"required not found", map[string]error{"item": fmt.Errorf("item: %w", gosolid.ErrNotFound)}, http.StatusNotFound},
		{"required error", map[string]error{"item": errSecret}, http.StatusInternalServerError},
		{"required status", map[string]error{"item": gone}, http.StatusGone},
		{"optional not found", map[string]error{"extra": gosolid.ErrNotFound}, http.StatusOK},
		{"optional error", map[string]error{"extra": errSecret}, http.StatusOK},
		{"optional redirect", map[string]error{"extra": gosolid.Redirect("/login")}, http.StatusFound},
		{"layout before page", map[string]error{"item": gosolid.ErrNotFound, "org": errSecret}, http.StatusInternalServerError},
		{"redirect before failures", map[string]error{"org": errSecret, "item": gosolid.Redirect("/login")}, http.StatusFound},
		{"secondary view not found", map[string]error{"side": gosolid.ErrNotFound}, http.StatusOK},
		{"secondary view error", map[string]error{"side": errSecret}, http.StatusOK},
		{"primary and secondary", map[string]error{"side": errSecret, "item": gosolid.ErrNotFound}, http.StatusNotFound},
		{"not-found page's data", map[string]error{"item": gosolid.ErrNotFound, "popular": errSecret}, http.StatusNotFound},
	} {
		t.Run(tt.name, func(t *testing.T) {
			app := failureApp(t, tt.fails, "item", "extra", "$layout[0].org", "1/side", "$not-found.popular")
			app.ResolveViews(func(r *http.Request) []gosolid.ViewRequest {
				return []gosolid.ViewRequest{{Name: "page", Path: r.URL.EscapedPath()}, {Name: "peek", Path: "/other"}}
			})
			rec := serve(t, app, http.MethodGet, "/items/i1")
			if rec.Code != tt.want {
				t.Errorf("status = %d, want %d", rec.Code, tt.want)
			}
			if strings.Contains(rec.Body.String(), "hunter2") {
				t.Errorf("body leaks the error: %s", rec.Body.String())
			}
		})
	}
}

// The not-found page's data loads under its own prefix, for the not-found
// page alone.
func TestRenderNotFoundPageData(t *testing.T) {
	app := failureApp(t, nil, "$not-found.popular", "popular", "$not-found.item")
	rec := serve(t, app, http.MethodGet, "/items/i1")
	if want := `$not-found.popular="popular";popular=undeclared;$not-found.item=undeclared;`; rec.Body.String() != want {
		t.Errorf("body = %s, want %s", rec.Body.String(), want)
	}
	// A path nothing matches is a 404 whatever its page's data does.
	app = failureApp(t, map[string]error{"popular": errSecret}, "popular")
	if rec := serve(t, app, http.MethodGet, "/nowhere"); rec.Code != http.StatusNotFound {
		t.Errorf("unmatched path with failing data = %d, want 404", rec.Code)
	}
}

// A result that can't be JSON, or a panic, is a 500 like any other error.
func TestUnencodableRequiredData(t *testing.T) {
	for name, load := range map[string]func(context.Context) (any, error){
		"NaN":   func(context.Context) (any, error) { return math.NaN(), nil },
		"panic": func(context.Context) (any, error) { panic("loader bug") },
	} {
		app := mustNew(t, gosolid.WithDist(fstest.MapFS{"routes.json": {Data: []byte(
			`{"version":1,"routes":[{"id":"p","path":"/p","params":[],"module":"p","layouts":[],"meta":{},"data":{"n":{"capability":"n"}}}]}`,
		)}}), gosolid.WithRuntime(&scriptRuntime{calls: []string{"n"}}))
		app.Handle("n", gosolid.NewLoaderNoInput(load))
		if rec := serve(t, app, http.MethodGet, "/p"); rec.Code != http.StatusInternalServerError || rec.Body.String() != "n=error;" {
			t.Errorf("%s: %d %q", name, rec.Code, rec.Body.String())
		}
	}
}

func TestDataFailureFrames(t *testing.T) {
	m, err := gosolid.ParseRouteManifest([]byte(failureRoutes))
	if err != nil {
		t.Fatal(err)
	}
	stream := func(fails map[string]error) []gosolid.DataStreamFrame {
		return checkStream(t, m, dataGet(t, failureApp(t, fails), "/items/i1", nil).Body.String())
	}

	frames := stream(map[string]error{"item": gosolid.ErrNotFound})
	if f := dataByKey(frames)["$not-found.popular"]; f.OK == nil || !*f.OK {
		t.Errorf("a required not_found sent no not-found page data: %+v", frames)
	}
	for name, fails := range map[string]map[string]error{
		"nothing failed":     nil,
		"required error":     {"item": errSecret},
		"optional not found": {"extra": gosolid.ErrNotFound},
	} {
		if _, ok := dataByKey(stream(fails))["$not-found.popular"]; ok {
			t.Errorf("%s: the stream has the not-found page's data", name)
		}
	}

	frames = stream(map[string]error{"item": gosolid.Redirect("/login")})
	if last := frames[len(frames)-1]; last.Type != gosolid.FrameRedirect || last.Location != "/login" {
		t.Errorf("last frame = %+v, want the loader's redirect", last)
	}
	// An off-origin redirect can't go in a frame.
	frames = stream(map[string]error{"item": gosolid.ExternalRedirect("https://sso.example/")})
	if f := dataByKey(frames)["item"]; f.Error == nil || f.Error.Code != gosolid.ErrCodeLoaderFailed {
		t.Errorf("external redirect = %+v, want loader_failed", f)
	}
}

// notFoundContextRoutes has a not-found page with flags middleware of its own.
// /machines and /plain have none, /flagged runs flags with another rule and /same with the
// same rule. The page and /same share the tenant rule.
const notFoundContextRoutes = `{"version":1,"routes":[
  {"id":"machine","path":"/machines/{id}","params":["id"],"module":"m","layouts":[],"meta":{},
   "data":{"m":{"capability":"m"},"extra":{"capability":"extra","optional":true}}},
  {"id":"plain","path":"/plain/{id}","params":["id"],"module":"p","layouts":[],"meta":{},"data":{"m":{"capability":"m"}}},
  {"id":"tenant","path":"/orgs/{id}","params":["id"],"module":"o","layouts":[],"meta":{"tenant":"org"},"data":{"m":{"capability":"m"}}},
  {"id":"flagged","path":"/flagged/{id}","params":["id"],"module":"f","layouts":[],"meta":{"flags":"page"},"data":{"m":{"capability":"m"}}},
  {"id":"same","path":"/same/{id}","params":["id"],"module":"s","layouts":[],"meta":{"flags":"404"},"data":{"m":{"capability":"m"}}},
  {"id":"not-found","path":"/404","params":[],"module":"nf","layouts":[],"meta":{"flags":"404"},"data":{"popular":{"capability":"popular"}}}
]}`

// notFoundContextApp's m finds nothing unless the test says otherwise. flags
// returns its rule and the id param, and ends the request with stop.
func notFoundContextApp(t *testing.T, fails map[string]error, stop error, rt gosolid.Runtime, options ...gosolid.Option) (app *gosolid.App, runs *[]string) {
	t.Helper()
	options = append(options, gosolid.WithDist(fstest.MapFS{"routes.json": {Data: []byte(notFoundContextRoutes)}}), gosolid.WithRuntime(rt))
	app = mustNew(t, options...)
	runs = &[]string{}
	echo := func(name string, stop error) *gosolid.Middleware[string, string, string] {
		return gosolid.NewMiddleware(func(_ context.Context, r *http.Request, rule string) (string, string, error) {
			*runs = append(*runs, name+" "+rule)
			v := rule + " " + r.PathValue("id")
			if rule != "404" {
				return v, v, nil
			}
			return v, v, stop
		})
	}
	flags := echo("flags", stop)
	app.Use("flags", flags)
	app.Use("tenant", echo("tenant", nil))
	for _, name := range []string{"m", "extra"} {
		app.Handle(name, gosolid.NewLoaderNoInput(func(context.Context) (string, error) { return name, fails[name] }))
	}
	app.Handle("popular", gosolid.NewLoaderNoInput(func(ctx context.Context) (string, error) {
		v, _ := flags.FromContext(ctx)
		return "popular for " + v, nil
	}))
	return app, runs
}

var missingM = map[string]error{"m": gosolid.ErrNotFound}

func TestNotFoundPageMiddlewareFrames(t *testing.T) {
	m, err := gosolid.ParseRouteManifest([]byte(notFoundContextRoutes))
	if err != nil {
		t.Fatal(err)
	}
	for _, tt := range []struct {
		name, path string
		fails      map[string]error
		stop       error
		contexts   []string
		runs       string
		popular    string
		last       gosolid.DataStreamFrame
	}{
		{name: "own middleware", path: "/plain/x", fails: missingM, contexts: []string{`{}`, `{"flags":"404 x"}`}, runs: `["flags 404"]`, popular: `"popular for 404 x"`},
		{name: "beside the route's", path: "/orgs/x", fails: missingM, contexts: []string{`{"tenant":"org x"}`, `{"flags":"404 x","tenant":"org x"}`}, runs: `["tenant org","flags 404"]`, popular: `"popular for 404 x"`},
		{name: "another rule", path: "/flagged/x", fails: missingM, contexts: []string{`{"flags":"page x"}`, `{"flags":"404 x"}`}, runs: `["flags page","flags 404"]`, popular: `"popular for 404 x"`},
		{name: "the same rule", path: "/same/x", fails: missingM, contexts: []string{`{"flags":"404 x"}`}, runs: `["flags 404"]`, popular: `"popular for 404 x"`},
		{name: "found", path: "/machines/x", contexts: nil, runs: `[]`},
		{name: "optional", path: "/machines/x", fails: map[string]error{"extra": gosolid.ErrNotFound}, runs: `[]`},
		{name: "another failure", path: "/machines/x", fails: map[string]error{"m": errSecret}, runs: `[]`},
		{name: "unmatched", path: "/nowhere", contexts: []string{`{"flags":"404 "}`}, runs: `["flags 404"]`},
		{name: "status", path: "/plain/x", fails: missingM, stop: gosolid.Status(http.StatusForbidden), contexts: []string{`{}`, `{}`}, runs: `["flags 404"]`, last: gosolid.DataStreamFrame{Type: gosolid.FrameStatus, Status: http.StatusForbidden}},
		{name: "redirect", path: "/orgs/x", fails: missingM, stop: gosolid.Redirect("/login"), contexts: []string{`{"tenant":"org x"}`, `{"tenant":"org x"}`}, runs: `["tenant org","flags 404"]`, last: gosolid.DataStreamFrame{Type: gosolid.FrameRedirect, Location: "/login"}},
		{name: "error", path: "/plain/x", fails: missingM, stop: errSecret, contexts: []string{`{}`, `{}`}, runs: `["flags 404"]`, last: gosolid.DataStreamFrame{Type: gosolid.FrameStatus, Status: http.StatusInternalServerError}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			app, runs := notFoundContextApp(t, tt.fails, tt.stop, &scriptRuntime{})
			body := dataGet(t, app, tt.path, nil).Body.String()
			frames := checkStream(t, m, body)
			var contexts []string
			for i := range frames {
				if frames[i].Type == gosolid.FrameContext {
					contexts = append(contexts, string(frames[i].Context))
				}
			}
			if mustString(contexts) != mustString(tt.contexts) {
				t.Errorf("contexts = %s, want %s", contexts, tt.contexts)
			}
			if got := mustString(*runs); got != tt.runs {
				t.Errorf("middleware runs = %s, want %s", got, tt.runs)
			}
			if got := string(dataByKey(frames)["$not-found.popular"].Data); got != tt.popular {
				t.Errorf("popular = %s, want %s", got, tt.popular)
			}
			if tt.last.Type == "" {
				tt.last.Type = gosolid.FrameDone
			}
			if last := frames[len(frames)-1]; mustString(last) != mustString(tt.last) {
				t.Errorf("last frame = %s, want %s", mustString(last), mustString(tt.last))
			}
			if strings.Contains(body, "hunter2") {
				t.Errorf("stream leaks the error: %s", body)
			}
		})
	}
}

// With data out before the key that finds nothing, the page's empty context
// goes unsaid, and the not-found page's still comes right before that key.
func TestNotFoundPageContextAfterData(t *testing.T) {
	m, err := gosolid.ParseRouteManifest([]byte(notFoundContextRoutes))
	if err != nil {
		t.Fatal(err)
	}
	app := mustNew(t, gosolid.WithDist(fstest.MapFS{"routes.json": {Data: []byte(notFoundContextRoutes)}}))
	app.Use("flags", gosolid.NewMiddleware(func(_ context.Context, _ *http.Request, rule string) (string, string, error) { return rule, rule, nil }))
	app.Handle("extra", gosolid.NewLoaderNoInput(func(context.Context) (string, error) { return "extra", nil }))
	app.Handle("popular", gosolid.NewLoaderNoInput(func(context.Context) (string, error) { return "popular", nil }))
	sent := make(chan struct{})
	app.Handle("m", gosolid.NewLoaderNoInput(func(context.Context) (string, error) {
		<-sent
		return "", gosolid.ErrNotFound
	}))
	rec := &signalRecorder{ResponseRecorder: httptest.NewRecorder(), want: `"extra"`, sent: sent}
	app.ServeHTTP(rec, httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/_data?path=/machines/x", http.NoBody))
	var got []string
	for _, f := range checkStream(t, m, rec.Body.String()) {
		got = append(got, string(f.Type)+f.Key+string(f.Context))
	}
	if want := `["match","dataextra","context{\"flags\":\"404\"}","datam","data$not-found.popular","done"]`; mustString(got) != want {
		t.Errorf("frames = %s, want %s", mustString(got), want)
	}
}

// signalRecorder closes sent once a write contains want.
type signalRecorder struct {
	*httptest.ResponseRecorder
	want string
	sent chan struct{}
	once sync.Once
}

func (s *signalRecorder) Write(p []byte) (int, error) {
	if bytes.Contains(p, []byte(s.want)) {
		s.once.Do(func() { close(s.sent) })
	}
	return s.ResponseRecorder.Write(p)
}

// A render asks for the context under "$not-found", and both views get their own.
func TestNotFoundPageMiddlewareRender(t *testing.T) {
	calls := []string{"m", "$not-found", "$not-found.popular", "1/$not-found", "1/$not-found.popular"}
	app, runs := notFoundContextApp(t, missingM, nil, &holdRuntime{scriptRuntime{calls: calls}})
	app.ResolveViews(func(r *http.Request) []gosolid.ViewRequest {
		return []gosolid.ViewRequest{{Name: "page", Path: r.URL.EscapedPath()}, {Name: "peek", Path: "/orgs/b"}}
	})
	rec := serve(t, app, http.MethodGet, "/machines/a")
	want := `m=error;$not-found={"flags":"404 a"};$not-found.popular="popular for 404 a";` +
		`1/$not-found={"flags":"404 b","tenant":"org b"};1/$not-found.popular="popular for 404 b";`
	if rec.Code != http.StatusNotFound || rec.Body.String() != want {
		t.Errorf("render = %d %s, want 404 %s", rec.Code, rec.Body.String(), want)
	}
	if got := mustString(*runs); got != `["tenant org","flags 404","flags 404"]` {
		t.Errorf("middleware runs = %s, want each once per view", got)
	}

	// The unmatched path's context came with the request, so there is no other.
	app, _ = notFoundContextApp(t, nil, nil, &holdRuntime{scriptRuntime{calls: []string{"$not-found"}}})
	if rec := serve(t, app, http.MethodGet, "/nowhere"); rec.Body.String() != "$not-found=undeclared;" {
		t.Errorf("unmatched = %s", rec.Body.String())
	}
}

// stopRuntime gives up before it writes when the not-found page's middleware
// stopped the request, as the server bundle does.
type stopRuntime struct{ scriptRuntime }

func (*stopRuntime) Render(ctx context.Context, _ gosolid.RenderRequest, data gosolid.DataFunc, _ io.Writer) error {
	_, _ = data(ctx, 0, "extra")
	_, _ = data(ctx, 0, "m")
	v, err := data(ctx, 0, "$not-found")
	if err != nil || mustString(v) != "null" {
		return fmt.Errorf("$not-found = %s, %w", mustString(v), err)
	}
	return errors.New("stopped")
}

type lateStopRuntime struct{ scriptRuntime }

func (*lateStopRuntime) Render(ctx context.Context, _ gosolid.RenderRequest, data gosolid.DataFunc, w io.Writer) error {
	if _, err := io.WriteString(w, "shell"); err != nil {
		return err
	}
	_, _ = data(ctx, 0, "m")
	_, err := data(ctx, 0, "$not-found")
	return err
}

func TestLateNotFoundMiddlewareErrorIsLogged(t *testing.T) {
	var logs bytes.Buffer
	logger := gosolid.WithLogger(gosolid.LoggerConfig{Handler: slog.NewTextHandler(&logs, nil)})
	app, _ := notFoundContextApp(t, missingM, errors.New("late lookup failed"), &lateStopRuntime{}, logger)
	rec := serve(t, app, http.MethodGet, "/machines/x")
	if rec.Code != http.StatusOK || rec.Body.String() != "shell" {
		t.Errorf("got %d %q, want the original shell", rec.Code, rec.Body.String())
	}
	if !strings.Contains(logs.String(), "late lookup failed") {
		t.Errorf("missing middleware error in log: %s", logs.String())
	}
}

func TestLoaderRedirectPrecedesNotFoundMiddlewareStop(t *testing.T) {
	fails := map[string]error{"m": gosolid.ErrNotFound, "extra": gosolid.Redirect("/login")}
	for _, stop := range []error{gosolid.Status(http.StatusForbidden), errSecret, gosolid.Redirect("/other")} {
		app, _ := notFoundContextApp(t, fails, stop, &stopRuntime{})
		rec := serve(t, app, http.MethodGet, "/machines/x")
		if rec.Code != http.StatusFound || rec.Header().Get("Location") != "/login" {
			t.Errorf("stop %v: got %d %q, want 302 to /login", stop, rec.Code, rec.Header().Get("Location"))
		}
	}
}

func TestNotFoundPageMiddlewareStopsRender(t *testing.T) {
	for _, tt := range []struct {
		stop     error
		code     int
		location string
	}{
		{gosolid.Redirect("/login"), http.StatusFound, "/login"},
		{gosolid.Status(http.StatusForbidden), http.StatusForbidden, ""},
		{errSecret, http.StatusInternalServerError, ""},
	} {
		app, _ := notFoundContextApp(t, missingM, tt.stop, &stopRuntime{})
		for _, path := range []string{"/machines/x", "/nowhere"} {
			rec := serve(t, app, http.MethodGet, path)
			if rec.Code != tt.code || rec.Header().Get("Location") != tt.location || strings.Contains(rec.Body.String(), "hunter2") {
				t.Errorf("%s, %v: %d %q %s", path, tt.stop, rec.Code, rec.Header().Get("Location"), rec.Body.String())
			}
		}
	}
}
