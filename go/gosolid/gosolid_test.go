package gosolid_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/lunarhue/gosolid/go/gosolid"
)

type machineInput struct {
	ID string `json:"id"`
}

type machine struct {
	ID     string `json:"id"`
	Online bool   `json:"online"`
}

type authRule struct {
	Session string `json:"session"`
}

type authCtx struct {
	Viewer string `json:"viewer"`
}

// authMW is the test app's "auth" middleware. Tests read its context with
// authMW.FromContext.
var authMW = gosolid.NewMiddleware(func(_ context.Context, r *http.Request, rule authRule) (authCtx, authCtx, error) {
	user := r.Header.Get("X-User")
	switch {
	case user != "":
		return authCtx{Viewer: user}, authCtx{Viewer: user}, nil
	case rule.Session == "required":
		return authCtx{}, authCtx{}, fmt.Errorf("no session: %w", gosolid.Redirect("/login?next="+r.URL.Path))
	case rule.Session == "forbidden":
		return authCtx{}, authCtx{}, gosolid.Status(http.StatusForbidden)
	default:
		return authCtx{}, authCtx{}, nil
	}
})

// mustNew returns gosolid.New(opts...) and fails t on an error.
func mustNew(t testing.TB, opts ...gosolid.Option) *gosolid.App {
	t.Helper()
	app, err := gosolid.New(opts...)
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	return app
}

func newTestApp(t *testing.T, opts ...gosolid.Option) *gosolid.App {
	t.Helper()
	app := mustNew(t, opts...)
	app.Handle("machine.get", gosolid.NewLoader(func(_ context.Context, in machineInput) (machine, error) {
		if in.ID == "missing" {
			return machine{}, errors.New("no such machine")
		}
		return machine{ID: in.ID, Online: true}, nil
	}))
	app.Handle("graphql", gosolid.NewRawLoader(func(_ context.Context, in struct{ Query string }) (json.RawMessage, error) {
		return json.RawMessage(`{"q":` + string(mustJSON(t, in.Query)) + `}`), nil
	}))
	app.Use("auth", authMW)
	return app
}

func mustJSON(t *testing.T, v any) []byte {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestCall(t *testing.T) {
	app := newTestApp(t)
	ctx := context.Background()

	got, err := app.Call(ctx, "machine.get", json.RawMessage(`{"id":"m1"}`))
	if err != nil {
		t.Fatal(err)
	}
	if m, ok := got.(machine); !ok || m != (machine{ID: "m1", Online: true}) {
		t.Fatalf("Call = %#v", got)
	}

	if _, err := app.Call(ctx, "nope", nil); !errors.Is(err, gosolid.ErrUnknownCall) {
		t.Errorf("unknown call: err = %v", err)
	}
	for _, in := range []string{`{"id":"m1","extra":1}`, `{"id":1}`, `{"id":"a"} {}`, `{`} {
		if _, err := app.Call(ctx, "machine.get", json.RawMessage(in)); !errors.Is(err, gosolid.ErrBadInput) {
			t.Errorf("input %s: err = %v, want ErrBadInput", in, err)
		}
	}
	if _, err := app.Call(ctx, "machine.get", json.RawMessage(`{"id":"missing"}`)); err == nil || errors.Is(err, gosolid.ErrBadInput) {
		t.Errorf("loader error: err = %v", err)
	}
	// Empty input decodes to the zero value.
	got, err = app.Call(ctx, "machine.get", nil)
	if m, ok := got.(machine); err != nil || !ok || m.ID != "" {
		t.Errorf("empty input: %v, %v", got, err)
	}
	raw, err := app.Call(ctx, "graphql", json.RawMessage(`{"Query":"{ a }"}`))
	if rm, ok := raw.(json.RawMessage); err != nil || !ok || string(rm) != `{"q":"{ a }"}` {
		t.Errorf("graphql = %s, %v", raw, err)
	}
}

func TestRunMiddleware(t *testing.T) {
	app := newTestApp(t)
	ctx := t.Context()
	req := func(user string) *http.Request {
		r := httptest.NewRequestWithContext(ctx, http.MethodGet, "/machines/m1", http.NoBody)
		if user != "" {
			r.Header.Set("X-User", user)
		}
		return r
	}

	for _, tt := range []struct {
		name, user, rule string
		want             authCtx
	}{
		{"allow", "ana", `{"session":"required"}`, authCtx{Viewer: "ana"}},
		{"no rule", "", ``, authCtx{}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			got, err := app.RunMiddleware(ctx, "auth", req(tt.user), json.RawMessage(tt.rule))
			if err != nil {
				t.Fatal(err)
			}
			c, ok := authMW.FromContext(got)
			if !ok || c != tt.want {
				t.Errorf("FromContext = %+v, %v; want %+v", c, ok, tt.want)
			}
		})
	}

	t.Run("redirect", func(t *testing.T) {
		_, err := app.RunMiddleware(ctx, "auth", req(""), json.RawMessage(`{"session":"required"}`))
		var re *gosolid.RedirectError
		if !errors.As(err, &re) || re.Location != "/login?next=/machines/m1" || re.External {
			t.Errorf("err = %v, redirect %+v", err, re)
		}
		if !strings.Contains(err.Error(), "no session") {
			t.Errorf("err = %v, want the middleware's wrapping kept", err)
		}
	})
	t.Run("status", func(t *testing.T) {
		_, err := app.RunMiddleware(ctx, "auth", req(""), json.RawMessage(`{"session":"forbidden"}`))
		var se *gosolid.StatusError
		if !errors.As(err, &se) || se.Code != http.StatusForbidden {
			t.Errorf("err = %v", err)
		}
	})

	if _, err := app.RunMiddleware(ctx, "nope", req(""), nil); !errors.Is(err, gosolid.ErrUnknownMiddleware) {
		t.Errorf("unknown middleware: err = %v", err)
	}
	if _, err := app.RunMiddleware(ctx, "auth", req(""), json.RawMessage(`{"bogus":1}`)); !errors.Is(err, gosolid.ErrBadInput) {
		t.Errorf("bad rule: err = %v", err)
	}
}

func TestFromContext(t *testing.T) {
	app := newTestApp(t)
	app.Handle("whoami", gosolid.NewLoaderNoInput(func(ctx context.Context) (string, error) {
		c, ok := authMW.FromContext(ctx)
		if !ok {
			return "", errors.New("auth did not run")
		}
		return c.Viewer, nil
	}))
	ctx := t.Context()
	if _, ok := authMW.FromContext(ctx); ok {
		t.Error("FromContext found a value before the middleware ran")
	}
	if _, err := app.Call(ctx, "whoami", nil); err == nil {
		t.Error("whoami without auth: want error")
	}

	r := httptest.NewRequestWithContext(ctx, http.MethodGet, "/", http.NoBody)
	r.Header.Set("X-User", "ana")
	ctx, err := app.RunMiddleware(ctx, "auth", r, nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, in := range []string{``, `{}`} {
		got, err := app.Call(ctx, "whoami", json.RawMessage(in))
		if err != nil || got != "ana" {
			t.Errorf("whoami(%q) = %v, %v", in, got, err)
		}
	}
	if _, err := app.Call(ctx, "whoami", json.RawMessage(`{"x":1}`)); !errors.Is(err, gosolid.ErrBadInput) {
		t.Errorf("whoami with input: err = %v", err)
	}

	// Each *Middleware is its own key, even with the same types.
	other := gosolid.NewMiddleware(func(context.Context, *http.Request, authRule) (authCtx, authCtx, error) {
		return authCtx{}, authCtx{}, nil
	})
	if _, ok := other.FromContext(ctx); ok {
		t.Error("another middleware's FromContext saw auth's value")
	}
}

func TestMiddlewareErrors(t *testing.T) {
	wantErr := errors.New("boom")
	mws := map[string]error{
		"bad-redirect":         gosolid.Redirect(""),
		"bad-status":           gosolid.Status(http.StatusOK),
		"fails":                wantErr,
		"hand-built-redirect":  &gosolid.RedirectError{Location: "//evil.com"},
		"hand-built-external":  fmt.Errorf("x: %w", &gosolid.RedirectError{Location: "javascript:alert(1)", External: true}),
		"hand-built-status":    &gosolid.StatusError{Code: http.StatusFound},
		"wrapped-good-status":  fmt.Errorf("x: %w", gosolid.Status(http.StatusTeapot)),
		"wrapped-external-idp": fmt.Errorf("x: %w", gosolid.ExternalRedirect("https://idp.example.com/auth")),
	}
	app := mustNew(t)
	for name, err := range mws {
		app.Use(name, gosolid.NewMiddleware(func(context.Context, *http.Request, struct{}) (int, int, error) { return 0, 0, err }))
	}
	ctx := t.Context()
	r := httptest.NewRequestWithContext(ctx, http.MethodGet, "/", http.NoBody)
	run := func(name string) error {
		_, err := app.RunMiddleware(ctx, name, r, nil)
		return err
	}
	if err := run("bad-redirect"); !errors.Is(err, gosolid.ErrBadRedirect) {
		t.Errorf("bad-redirect: err = %v", err)
	}
	for _, name := range []string{"bad-status", "hand-built-status"} {
		if err := run(name); !errors.Is(err, gosolid.ErrBadStatus) {
			t.Errorf("%s: err = %v", name, err)
		}
	}
	if err := run("fails"); !errors.Is(err, wantErr) {
		t.Errorf("fails: err = %v", err)
	}
	for _, name := range []string{"hand-built-redirect", "hand-built-external"} {
		var re *gosolid.RedirectError
		if err := run(name); !errors.Is(err, gosolid.ErrBadRedirect) || errors.As(err, &re) {
			t.Errorf("%s: err = %v, want ErrBadRedirect and no RedirectError", name, err)
		}
	}
	var se *gosolid.StatusError
	if err := run("wrapped-good-status"); !errors.As(err, &se) || se.Code != http.StatusTeapot {
		t.Errorf("wrapped-good-status: err = %v", err)
	}
	var re *gosolid.RedirectError
	if err := run("wrapped-external-idp"); !errors.As(err, &re) || !re.External || re.Location != "https://idp.example.com/auth" {
		t.Errorf("wrapped-external-idp: err = %v", err)
	}
}

func TestControlErrors(t *testing.T) {
	var re *gosolid.RedirectError
	err := fmt.Errorf("session expired: %w", gosolid.Redirect("/login"))
	if !errors.As(err, &re) || re.Location != "/login" || re.External {
		t.Errorf("wrapped Redirect: %v, %+v", err, re)
	}
	if got := re.Error(); got != "gosolid: redirect to /login" {
		t.Errorf("RedirectError.Error = %q", got)
	}
	err = fmt.Errorf("sign in: %w", gosolid.ExternalRedirect("https://idp.example.com/auth"))
	if !errors.As(err, &re) || re.Location != "https://idp.example.com/auth" || !re.External {
		t.Errorf("wrapped ExternalRedirect: %v, %+v", err, re)
	}
	var se *gosolid.StatusError
	err = fmt.Errorf("not yours: %w", gosolid.Status(http.StatusForbidden))
	if !errors.As(err, &se) || se.Code != http.StatusForbidden {
		t.Errorf("wrapped Status: %v, %+v", err, se)
	}
	if got := se.Error(); got != "gosolid: status 403" {
		t.Errorf("StatusError.Error = %q", got)
	}
	for _, code := range []int{0, 200, 302, 399, 600} {
		if err := gosolid.Status(code); !errors.Is(err, gosolid.ErrBadStatus) || errors.As(err, &se) {
			t.Errorf("Status(%d) = %v, want ErrBadStatus", code, err)
		}
	}
	for _, code := range []int{400, 404, 503, 599} {
		if err := gosolid.Status(code); !errors.As(err, &se) || se.Code != code {
			t.Errorf("Status(%d) = %v", code, err)
		}
	}
}

func TestRegistrationPanics(t *testing.T) {
	app := newTestApp(t)
	intLoader := gosolid.NewLoader(func(context.Context, struct{}) (int, error) { return 0, nil })
	cases := map[string]func(){
		"duplicate loader": func() { app.Handle("machine.get", intLoader) },
		"duplicate middleware": func() {
			app.Use("auth", gosolid.NewMiddleware(func(context.Context, *http.Request, struct{}) (struct{}, gosolid.NoClient, error) {
				return struct{}{}, gosolid.NoClient{}, nil
			}))
		},
		"invalid name":            func() { app.Handle("has space", intLoader) },
		"invalid middleware name": func() { app.Use("a b", authMW) },
		"nil endpoint":            func() { app.Handle("nil.endpoint", nil) },
		"nil interceptor":         func() { app.Use("nil.mw", nil) },
		"typed nil loader":        func() { app.Handle("nil.loader", (*gosolid.Func[struct{}, int])(nil)) },
		"typed nil middleware":    func() { app.Use("nil.typed", (*gosolid.Middleware[struct{}, int, int])(nil)) },
		"nil loader func":         func() { gosolid.NewLoader[struct{}, int](nil) },
		"nil no-input func":       func() { gosolid.NewLoaderNoInput[int](nil) },
		"nil func":                func() { gosolid.NewFunc[struct{}, int](nil) },
		"unknown kind":            func() { gosolid.WithKind("action") },
		"nil raw loader func":     func() { gosolid.NewRawLoader[struct{}](nil) },
		"nil middleware func":     func() { gosolid.NewMiddleware[struct{}, int, int](nil) },
	}
	for name, fn := range cases {
		t.Run(name, func(t *testing.T) {
			defer func() {
				if recover() == nil {
					t.Error("no panic")
				}
			}()
			fn()
		})
	}
}

func TestFuncKinds(t *testing.T) {
	text := func(context.Context, struct{}) (string, error) { return "v", nil }
	raw := func(context.Context, struct{}) (json.RawMessage, error) { return json.RawMessage(`"v"`), nil }
	asRaw := gosolid.WithKind(gosolid.KindRawLoader)
	tests := []struct {
		name string
		fn   gosolid.Endpoint
		want gosolid.FuncKind
	}{
		{"func", gosolid.NewFunc(text), gosolid.KindLoader},
		{"func.raw", gosolid.NewFunc(raw, nil, asRaw), gosolid.KindRawLoader},
		{"loader", gosolid.NewLoader(text), gosolid.KindLoader},
		{"loader.option", gosolid.NewLoader(raw, asRaw), gosolid.KindRawLoader},
		{"noinput", gosolid.NewLoaderNoInput(func(context.Context) (string, error) { return "v", nil }), gosolid.KindLoader},
		{"raw", gosolid.NewRawLoader(raw), gosolid.KindRawLoader},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			app := newTestApp(t)
			app.Handle(tt.name, tt.fn)
			for _, c := range app.Calls() {
				if c.Name == tt.name && c.Kind != tt.want {
					t.Errorf("kind = %q, want %q", c.Kind, tt.want)
				}
			}
			v, err := app.Call(context.Background(), tt.name, nil)
			if err != nil {
				t.Fatal(err)
			}
			got, isRaw := v.(json.RawMessage)
			if isRaw && string(got) != `"v"` || !isRaw && v != "v" {
				t.Errorf("value = %v", v)
			}
		})
	}
}

func TestIntrospection(t *testing.T) {
	app := newTestApp(t)
	calls := app.Calls()
	if len(calls) != 2 || calls[0].Name != "graphql" || calls[1].Name != "machine.get" {
		t.Fatalf("Calls = %+v", calls)
	}
	if calls[0].Kind != gosolid.KindRawLoader || calls[1].Kind != gosolid.KindLoader {
		t.Errorf("kinds = %s, %s", calls[0].Kind, calls[1].Kind)
	}
	if calls[1].Input.Name() != "machineInput" || calls[1].Output.Name() != "machine" {
		t.Errorf("machine.get types = %v -> %v", calls[1].Input, calls[1].Output)
	}
	mws := app.Middlewares()
	if len(mws) != 1 || mws[0].Rule.Name() != "authRule" || mws[0].Server.Name() != "authCtx" || mws[0].Client.Name() != "authCtx" {
		t.Errorf("Middlewares = %+v", mws)
	}
}

func TestViews(t *testing.T) {
	app := mustNew(t)
	r := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/machines/m1?p=/peek/x", http.NoBody)
	if got := app.Views(r); len(got) != 1 || got[0] != (gosolid.ViewRequest{Name: "page", Path: "/machines/m1"}) {
		t.Errorf("default Views = %+v", got)
	}
	app.ResolveViews(func(r *http.Request) []gosolid.ViewRequest {
		views := []gosolid.ViewRequest{{Name: "page", Path: r.URL.Path}}
		if p := r.URL.Query().Get("p"); p != "" {
			views = append(views, gosolid.ViewRequest{Name: "peek", Path: p})
		}
		return views
	})
	if got := app.Views(r); len(got) != 2 || got[1].Path != "/peek/x" {
		t.Errorf("resolved Views = %+v", got)
	}
}

// renderRoutes declares the "summary" data fakeRuntime loads.
const renderRoutes = `{"version":1,"routes":[
  {"id":"machine","path":"/machines/{id}","params":["id"],"module":"m","layouts":[],"meta":{},
   "data":{"summary":{"call":"machine.get","input":{"id":{"$param":"id"}}}}},
  {"id":"home","path":"/","params":[],"module":"h","layouts":[],"meta":{},
   "data":{"summary":{"call":"machine.get","input":{"id":"m1"}}}}
]}`

// withRenderRoutes serves renderRoutes.
func withRenderRoutes() gosolid.Option {
	return gosolid.WithDist(fstest.MapFS{"routes.json": {Data: []byte(renderRoutes)}})
}

// fakeRuntime records the request it got and writes a fixed body after the
// first view's "summary" data.
type fakeRuntime struct {
	got  gosolid.RenderRequest
	body string
	err  error
}

func (f *fakeRuntime) Render(ctx context.Context, req gosolid.RenderRequest, data gosolid.DataFunc, out io.Writer) error {
	f.got = req
	if f.body != "" {
		v, err := data(ctx, 0, "summary")
		if err != nil {
			return err
		}
		if _, err := io.WriteString(out, f.body+mustString(v)); err != nil {
			return err
		}
	}
	return f.err
}

func (*fakeRuntime) Close() error { return nil }

func mustString(v any) string {
	b, _ := json.Marshal(v)
	return string(b)
}

func serve(t *testing.T, h http.Handler, method, target string) *httptest.ResponseRecorder {
	t.Helper()
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequestWithContext(t.Context(), method, target, http.NoBody))
	return rec
}

func TestHandlerRender(t *testing.T) {
	rt := &fakeRuntime{body: "<p>"}
	app := newTestApp(t, withRenderRoutes(), gosolid.WithRuntime(rt), gosolid.WithBuildID("b1"))
	rec := serve(t, app, http.MethodGet, "/machines/m1?tab=logs")
	if rec.Code != http.StatusOK || rec.Body.String() != `<p>{"id":"m1","online":true}` {
		t.Fatalf("GET = %d %q", rec.Code, rec.Body.String())
	}
	if rec.Header().Get(gosolid.HeaderBuildID) != "b1" {
		t.Errorf("build ID header = %q", rec.Header().Get(gosolid.HeaderBuildID))
	}
	if ct := rec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "text/html") {
		t.Errorf("Content-Type = %q", ct)
	}
	want := gosolid.RenderRequest{URL: "/machines/m1?tab=logs", BuildID: "b1", Views: []gosolid.ViewRequest{{Name: "page", Path: "/machines/m1"}}}
	if rt.got.URL != want.URL || rt.got.BuildID != want.BuildID || len(rt.got.Views) != 1 || rt.got.Views[0] != want.Views[0] {
		t.Errorf("RenderRequest = %+v", rt.got)
	}
	if r := rt.got.Routes; len(r) != 1 || r[0].ID != "machine" || r[0].Params["id"] != "m1" {
		t.Errorf("RenderRequest.Routes = %+v", r)
	}

	if rec := serve(t, app, http.MethodPost, "/"); rec.Code != http.StatusMethodNotAllowed {
		t.Errorf("POST = %d", rec.Code)
	}
}

func TestHandlerRenderError(t *testing.T) {
	// Nothing written yet: the error becomes a 500.
	app := mustNew(t, gosolid.WithRuntime(&fakeRuntime{err: errors.New("boom")}))
	if rec := serve(t, app, http.MethodGet, "/"); rec.Code != http.StatusInternalServerError {
		t.Errorf("code = %d", rec.Code)
	}
	// Body already streaming: the status stays 200 and the body is kept.
	app = newTestApp(t, withRenderRoutes(), gosolid.WithRuntime(&fakeRuntime{body: "<p>", err: errors.New("late")}))
	rec := serve(t, app, http.MethodGet, "/")
	if rec.Code != http.StatusOK || !strings.HasPrefix(rec.Body.String(), "<p>") {
		t.Errorf("late error = %d %q", rec.Code, rec.Body.String())
	}
}

func TestRenderErrorLogged(t *testing.T) {
	var buf bytes.Buffer
	app := mustNew(t, gosolid.WithLogger(gosolid.LoggerConfig{Handler: slog.NewTextHandler(&buf, nil)}), gosolid.WithRuntime(&fakeRuntime{err: errors.New("engine exploded")}))
	if rec := serve(t, app, http.MethodGet, "/x?token=s3cret"); rec.Code != http.StatusInternalServerError || strings.Contains(rec.Body.String(), "exploded") {
		t.Errorf("response = %d %q", rec.Code, rec.Body.String())
	}
	errLine, _, _ := strings.Cut(buf.String(), "\n")
	if !strings.Contains(errLine, "engine exploded") || !strings.Contains(errLine, "path=/x ") {
		t.Errorf("log = %q", buf.String())
	}
	// The query can carry secrets, so the error log leaves it out.
	if strings.Contains(errLine, "s3cret") {
		t.Errorf("render error log has the query: %q", errLine)
	}
}

func TestMountOnMux(t *testing.T) {
	app := newTestApp(t, withRenderRoutes(), gosolid.WithRuntime(&fakeRuntime{body: "<p>"}), gosolid.WithBuildID("b1"))
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) { _, _ = io.WriteString(w, "ok") })
	mux.Handle("/", app)
	if rec := serve(t, mux, http.MethodGet, "/healthz"); rec.Body.String() != "ok" {
		t.Errorf("healthz = %d %q", rec.Code, rec.Body.String())
	}
	rec := serve(t, mux, http.MethodGet, "/machines/m1")
	if rec.Code != http.StatusOK || !strings.HasPrefix(rec.Body.String(), "<p>") || rec.Header().Get(gosolid.HeaderBuildID) != "b1" {
		t.Errorf("page via mux = %d %q", rec.Code, rec.Body.String())
	}
}

func TestHandlerWithoutRuntime(t *testing.T) {
	h := mustNew(t)
	if rec := serve(t, h, http.MethodGet, "/"); rec.Code != http.StatusServiceUnavailable {
		t.Errorf("page = %d", rec.Code)
	}
	if rec := serve(t, h, http.MethodGet, "/_client/client.js"); rec.Code != http.StatusNotFound {
		t.Errorf("client without webFS = %d", rec.Code)
	}
	rec := serve(t, h, http.MethodGet, "/_data?path=/")
	if rec.Code != http.StatusNotFound || !strings.Contains(rec.Body.String(), gosolid.CodeNoRoute) {
		t.Errorf("/_data = %d %q", rec.Code, rec.Body.String())
	}
}

func TestHandlerClientAssets(t *testing.T) {
	webFS := fstest.MapFS{"client/client.js": {Data: []byte("console.log(1)")}}
	h := mustNew(t, gosolid.WithDist(webFS))
	rec := serve(t, h, http.MethodGet, "/_client/client.js")
	if rec.Code != http.StatusOK || rec.Body.String() != "console.log(1)" {
		t.Errorf("asset = %d %q", rec.Code, rec.Body.String())
	}
	if rec := serve(t, h, http.MethodGet, "/_client/missing.js"); rec.Code != http.StatusNotFound {
		t.Errorf("missing asset = %d", rec.Code)
	}
}

func readManifest(t *testing.T, path string) *gosolid.RouteManifest {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	m, err := gosolid.ParseRouteManifest(b)
	if err != nil {
		t.Fatal(err)
	}
	return m
}

func readStream(t *testing.T, path string) []gosolid.DataStreamFrame {
	t.Helper()
	f, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = f.Close() }()
	frames, err := gosolid.ParseDataStream(f)
	if err != nil {
		t.Fatal(err)
	}
	return frames
}

func TestParseRouteManifest(t *testing.T) {
	m := readManifest(t, filepath.Join("testdata", "routes.json"))
	if len(m.Routes) != 3 {
		t.Fatalf("manifest = %+v", m)
	}
	r, ok := m.Route("machines-detail")
	if !ok || r.Path != "/machines/{id}" || r.Data["summary"].Call != "machine.get" || string(r.Meta["auth"]) == "" {
		t.Errorf("route = %+v", r)
	}
	if _, ok := m.Route("nope"); ok {
		t.Error("Route(nope) found something")
	}
}

func TestParseRouteManifestErrors(t *testing.T) {
	route := func(fields string) string {
		return `{"version":1,"routes":[{"id":"a","path":"/a","params":[],"module":"p.tsx","layouts":[],"meta":{},"data":{}` + fields + `}]}`
	}
	tests := map[string]string{
		"not json":          `{`,
		"unknown field":     route(`,"extra":1`),
		"wrong version":     `{"version":2,"routes":[]}`,
		"empty id":          `{"version":1,"routes":[{"id":"","path":"/","module":"p.tsx"}]}`,
		"duplicate id":      `{"version":1,"routes":[{"id":"a","path":"/a","module":"p"},{"id":"a","path":"/b","module":"p"}]}`,
		"empty module":      `{"version":1,"routes":[{"id":"a","path":"/a","module":""}]}`,
		"relative path":     `{"version":1,"routes":[{"id":"a","path":"a","module":"p"}]}`,
		"bad wildcard":      `{"version":1,"routes":[{"id":"a","path":"/a{x}","module":"p"}]}`,
		"conflicting paths": `{"version":1,"routes":[{"id":"a","path":"/m/{x}","params":["x"],"module":"p"},{"id":"b","path":"/m/{y}","params":["y"],"module":"p"}]}`,
		"params mismatch":   `{"version":1,"routes":[{"id":"a","path":"/m/{id}","params":["x"],"module":"p"}]}`,
		"params missing":    `{"version":1,"routes":[{"id":"a","path":"/m/{id}","module":"p"}]}`,
		"repeated param":    `{"version":1,"routes":[{"id":"a","path":"/{x}/{x}","params":["x","x"],"module":"p"}]}`,
		"bad meta key":      `{"version":1,"routes":[{"id":"a","path":"/","module":"p","meta":{"a b":{}}}]}`,
		"bad call name":     `{"version":1,"routes":[{"id":"a","path":"/","module":"p","data":{"x":{"call":""}}}]}`,
		"unknown param ref": `{"version":1,"routes":[{"id":"a","path":"/{id}","params":["id"],"module":"p","data":{"x":{"call":"c","input":{"id":{"$param":"nope"}}}}}]}`,
		"empty data key":    `{"version":1,"routes":[{"id":"a","path":"/","module":"p","data":{"":{"call":"c"}}}]}`,
		"optional no splat": `{"version":1,"routes":[{"id":"a","path":"/a/{x}","params":["x"],"optionalSplat":true,"module":"p"}]}`,
		"optional static":   `{"version":1,"routes":[{"id":"a","path":"/a","optionalSplat":true,"module":"p"}]}`,
		"optional conflict": `{"version":1,"routes":[{"id":"a","path":"/a","module":"p"},{"id":"b","path":"/a/{x...}","params":["x"],"optionalSplat":true,"module":"p"}]}`,
	}
	for name, in := range tests {
		t.Run(name, func(t *testing.T) {
			if _, err := gosolid.ParseRouteManifest([]byte(in)); err == nil {
				t.Error("want error")
			}
		})
	}
}

func TestParseDataStream(t *testing.T) {
	frames := readStream(t, filepath.Join("testdata", "data-stream.ndjson"))
	types := make([]string, len(frames))
	for i := range frames {
		types[i] = string(frames[i].Type)
	}
	if got := strings.Join(types, ","); got != "match,data,data,done" {
		t.Errorf("types = %s", got)
	}
	if frames[0].Params["id"] != "m1" || frames[1].Error == nil || frames[1].Error.Code != gosolid.ErrCodeTimeout {
		t.Errorf("frames = %+v", frames)
	}
	m := readManifest(t, filepath.Join("testdata", "routes.json"))
	if err := m.CheckStream(frames); err != nil {
		t.Error(err)
	}
}

func TestParseDataStreamShapes(t *testing.T) {
	const (
		match = `{"type":"match","buildId":"b","route":"r"}` + "\n"
		done  = `{"type":"done"}`
	)
	ok := map[string]string{
		"no data":        match + done + "\n",
		"null data":      match + `{"type":"data","key":"a","ok":true,"data":null}` + "\n" + done,
		"failed loader":  match + `{"type":"data","key":"a","ok":false,"error":{"code":"loader_failed"}}` + "\n" + done,
		"error message":  match + `{"type":"data","key":"a","ok":false,"error":{"code":"timeout","message":"Timed out"}}` + "\n" + done,
		"two data lines": match + `{"type":"data","key":"a","ok":true,"data":1}` + "\n" + `{"type":"data","key":"b","ok":true,"data":2}` + "\n" + done,
		"redirect":       `{"type":"redirect","location":"/auth/login?next=/a"}`,
		"status":         `{"type":"status","status":403}` + "\n",
		"status 503":     `{"type":"status","status":503}`,
		"context":        match + `{"type":"context","context":{"auth":{"viewer":"ada"}}}` + "\n" + `{"type":"data","key":"a","ok":true,"data":1}` + "\n" + done,
		"context only":   match + `{"type":"context","context":{}}` + "\n" + done,
	}
	for _, code := range gosolid.ErrorCodes() {
		ok["code "+string(code)] = match + `{"type":"data","key":"a","ok":false,"error":{"code":"` + string(code) + `"}}` + "\n" + done
	}
	for name, in := range ok {
		t.Run(name, func(t *testing.T) {
			if _, err := gosolid.ParseDataStream(strings.NewReader(in)); err != nil {
				t.Error(err)
			}
		})
	}
	bad := map[string]string{
		"empty":               ``,
		"blank line":          match + "\n" + done,
		"unknown field":       match + `{"type":"done","x":1}`,
		"unknown type":        match + `{"type":"bogus"}` + "\n" + done,
		"no type":             match + `{}` + "\n" + done,
		"match without build": `{"type":"match","route":"r"}` + "\n" + done,
		"match with key":      `{"type":"match","buildId":"b","route":"r","key":"a"}` + "\n" + done,
		"starts with data":    `{"type":"data","key":"a","ok":true,"data":1}` + "\n" + done,
		"no done":             match + `{"type":"data","key":"a","ok":true,"data":1}`,
		"only match":          match,
		"match then status":   match + `{"type":"status","status":403}`,
		"status then done":    `{"type":"status","status":403}` + "\n" + done,
		"two matches":         match + match + done,
		"repeated key":        match + `{"type":"data","key":"a","ok":true,"data":1}` + "\n" + `{"type":"data","key":"a","ok":true,"data":1}` + "\n" + done,
		"ok without data":     match + `{"type":"data","key":"a","ok":true}` + "\n" + done,
		"error with data":     match + `{"type":"data","key":"a","ok":false,"error":{"message":"x"},"data":1}` + "\n" + done,
		"error no code":       match + `{"type":"data","key":"a","ok":false,"error":{}}` + "\n" + done,
		"error only message":  match + `{"type":"data","key":"a","ok":false,"error":{"message":"x"}}` + "\n" + done,
		"unknown error code":  match + `{"type":"data","key":"a","ok":false,"error":{"code":"EOF"}}` + "\n" + done,
		"error extra field":   match + `{"type":"data","key":"a","ok":false,"error":{"code":"timeout","stack":"x"}}` + "\n" + done,
		"failed without err":  match + `{"type":"data","key":"a","ok":false}` + "\n" + done,
		"data without ok":     match + `{"type":"data","key":"a","data":1}` + "\n" + done,
		"data with route":     match + `{"type":"data","key":"a","ok":true,"data":1,"route":"r"}` + "\n" + done,
		"done with key":       match + `{"type":"done","key":"a"}`,
		"match with status":   `{"type":"match","buildId":"b","route":"r","status":403}` + "\n" + done,
		"data with location":  match + `{"type":"data","key":"a","ok":true,"data":1,"location":"/x"}` + "\n" + done,
		"empty location":      match + `{"type":"redirect","location":""}`,
		"no location":         match + `{"type":"redirect"}`,
		"absolute location":   match + `{"type":"redirect","location":"https://evil.com/"}`,
		"scheme-relative":     match + `{"type":"redirect","location":"//evil.com/"}`,
		"backslash location":  match + `{"type":"redirect","location":"/\\evil.com/"}`,
		"relative location":   match + `{"type":"redirect","location":"login"}`,
		"control char":        match + `{"type":"redirect","location":"/a\u000d\u000aSet-Cookie: x"}`,
		"C1 control char":     match + `{"type":"redirect","location":"/a\u0085"}`,
		"redirect with key":   match + `{"type":"redirect","location":"/x","key":"a"}`,
		"redirect w/ status":  match + `{"type":"redirect","location":"/x","status":302}`,
		"status with loc":     match + `{"type":"status","status":403,"location":"/x"}`,
		"no status":           match + `{"type":"status"}`,
		"status 200":          match + `{"type":"status","status":200}`,
		"status 302":          match + `{"type":"status","status":302}`,
		"status 600":          match + `{"type":"status","status":600}`,
		"status string":       match + `{"type":"status","status":"403"}`,
		"starts with status":  `{"type":"status","status":403}` + "\n" + done,
		"redirect then done":  match + `{"type":"redirect","location":"/x"}` + "\n" + done,
		"two status frames":   match + `{"type":"status","status":403}` + "\n" + `{"type":"status","status":403}`,
		"context no object":   match + `{"type":"context"}` + "\n" + done,
		"context null":        match + `{"type":"context","context":null}` + "\n" + done,
		"context array":       match + `{"type":"context","context":[1]}` + "\n" + done,
		"context string":      match + `{"type":"context","context":"ada"}` + "\n" + done,
		"context with key":    match + `{"type":"context","context":{},"key":"a"}` + "\n" + done,
		"match with context":  `{"type":"match","buildId":"b","route":"r","context":{}}` + "\n" + done,
		"data with context":   match + `{"type":"data","key":"a","ok":true,"data":1,"context":{}}` + "\n" + done,
		"context after data":  match + `{"type":"data","key":"a","ok":true,"data":1}` + "\n" + `{"type":"context","context":{}}` + "\n" + done,
		"two context frames":  match + `{"type":"context","context":{}}` + "\n" + `{"type":"context","context":{}}` + "\n" + done,
		"context then status": match + `{"type":"context","context":{}}` + "\n" + `{"type":"status","status":403}`,
		"starts with context": `{"type":"context","context":{}}` + "\n" + done,
	}
	for name, in := range bad {
		t.Run(name, func(t *testing.T) {
			if _, err := gosolid.ParseDataStream(strings.NewReader(in)); err == nil {
				t.Error("want error")
			}
		})
	}
}

func TestCheckStream(t *testing.T) {
	m := readManifest(t, filepath.Join("testdata", "routes.json"))
	const (
		match = `{"type":"match","buildId":"b","route":"machines-detail","params":{"id":"m1"}}` + "\n"
		sum   = `{"type":"data","key":"summary","ok":true,"data":1}` + "\n"
		det   = `{"type":"data","key":"detail","ok":true,"data":2}` + "\n"
		done  = `{"type":"done"}`
	)
	tests := map[string]struct {
		in     string
		wantOK bool
	}{
		"complete":      {match + det + sum + done, true},
		"with context":  {match + `{"type":"context","context":{"auth":{}}}` + "\n" + det + sum + done, true},
		"context, gap":  {match + `{"type":"context","context":{"auth":{}}}` + "\n" + sum + done, false},
		"missing key":   {match + sum + done, false},
		"extra key":     {match + sum + det + `{"type":"data","key":"x","ok":true,"data":3}` + "\n" + done, false},
		"unknown route": {`{"type":"match","buildId":"b","route":"nope"}` + "\n" + done, false},
		"missing param": {`{"type":"match","buildId":"b","route":"machines-detail"}` + "\n" + sum + det + done, false},
		"extra param":   {`{"type":"match","buildId":"b","route":"machines-detail","params":{"id":"m1","x":"y"}}` + "\n" + sum + det + done, false},
		"redirect":      {`{"type":"redirect","location":"/login"}`, true},
		"status":        {`{"type":"status","status":403}`, true},
	}
	for name, tt := range tests {
		t.Run(name, func(t *testing.T) {
			frames, err := gosolid.ParseDataStream(strings.NewReader(tt.in))
			if err != nil {
				t.Fatal(err)
			}
			if err := m.CheckStream(frames); (err == nil) != tt.wantOK {
				t.Errorf("CheckStream err = %v, want ok=%v", err, tt.wantOK)
			}
		})
	}
	if err := m.CheckStream(nil); err == nil {
		t.Error("CheckStream(nil): want error")
	}
	opt := gosolid.RouteManifest{Version: gosolid.ManifestVersion, Routes: []gosolid.RouteEntry{
		{ID: "docs", Path: "/docs/{slug...}", Params: []string{"slug"}, OptionalSplat: true, Module: "d"},
		{ID: "blog", Path: "/blog/{slug...}", Params: []string{"slug"}, Module: "b"},
		{ID: "post", Path: "/posts/{slug}", Params: []string{"slug"}, Module: "p"},
	}}
	for in, wantOK := range map[string]bool{
		`{"type":"match","buildId":"b","route":"docs","params":{"slug":""}}`:    true,
		`{"type":"match","buildId":"b","route":"docs","params":{"slug":"a/b"}}`: true,
		`{"type":"match","buildId":"b","route":"docs"}`:                         false,
		`{"type":"match","buildId":"b","route":"blog","params":{"slug":""}}`:    true,
		`{"type":"match","buildId":"b","route":"blog"}`:                         false,
		`{"type":"match","buildId":"b","route":"post","params":{"slug":""}}`:    false,
	} {
		frames, err := gosolid.ParseDataStream(strings.NewReader(in + "\n" + `{"type":"done"}`))
		if err != nil {
			t.Fatal(err)
		}
		if err := opt.CheckStream(frames); (err == nil) != wantOK {
			t.Errorf("CheckStream(%s) err = %v, want ok=%v", in, err, wantOK)
		}
	}
}

// TestSharedContract checks every fixture in the repo's contract/
// directory, which the TypeScript packages test against too. It skips when
// the directory is not there, as in a copy of the Go module on its own.
func TestSharedContract(t *testing.T) {
	dir := filepath.Join("..", "..", "contract")
	routesPath := filepath.Join(dir, "routes.json")
	if _, err := os.Stat(routesPath); err != nil {
		t.Skip("contract/routes.json not present")
	}
	m := readManifest(t, routesPath)

	streams, err := filepath.Glob(filepath.Join(dir, "*.ndjson"))
	if err != nil {
		t.Fatal(err)
	}
	if len(streams) == 0 {
		t.Fatal("no contract/*.ndjson fixtures")
	}
	types := map[gosolid.FrameType]bool{}
	for _, path := range streams {
		t.Run(filepath.Base(path), func(t *testing.T) {
			frames := readStream(t, path)
			if err := m.CheckStream(frames); err != nil {
				t.Error(err)
			}
			for i := range frames {
				types[frames[i].Type] = true
			}
		})
	}
	// Between them the fixtures show every frame type.
	for _, want := range []gosolid.FrameType{gosolid.FrameMatch, gosolid.FrameContext, gosolid.FrameData, gosolid.FrameDone, gosolid.FrameRedirect, gosolid.FrameStatus} {
		if !types[want] {
			t.Errorf("no fixture has a %q frame", want)
		}
	}

	b, err := os.ReadFile(filepath.Join(dir, "error-codes.json"))
	if err != nil {
		t.Fatal(err)
	}
	var codes []gosolid.ErrorCode
	if err := json.Unmarshal(b, &codes); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(codes, gosolid.ErrorCodes()) {
		t.Errorf("contract/error-codes.json = %v, Go has %v", codes, gosolid.ErrorCodes())
	}
}
