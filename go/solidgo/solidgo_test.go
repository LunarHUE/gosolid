package solidgo_test

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/lunarhue/solidgo/go/solidgo"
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

func newTestApp(t *testing.T, opts ...solidgo.Option) *solidgo.App {
	t.Helper()
	app := solidgo.New(nil, opts...)
	solidgo.Loader(app, "machine.get", func(_ context.Context, in machineInput) (machine, error) {
		if in.ID == "missing" {
			return machine{}, errors.New("no such machine")
		}
		return machine{ID: in.ID, Online: true}, nil
	})
	solidgo.Capability(app, "graphql", func(_ context.Context, in struct{ Query string }) (json.RawMessage, error) {
		return json.RawMessage(`{"q":` + string(mustJSON(t, in.Query)) + `}`), nil
	})
	solidgo.Middleware(app, "auth", func(_ context.Context, req solidgo.MiddlewareReq[authRule]) (solidgo.Decision[authCtx], error) {
		user := req.HTTP.Header.Get("X-User")
		switch {
		case user != "":
			return solidgo.Allow(authCtx{Viewer: user}), nil
		case req.Rule.Session == "required":
			return solidgo.Redirect[authCtx]("/login?next=" + req.HTTP.URL.Path), nil
		case req.Rule.Session == "forbidden":
			return solidgo.Status[authCtx](http.StatusForbidden), nil
		default:
			return solidgo.Allow(authCtx{}), nil
		}
	})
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

	if _, err := app.Call(ctx, "nope", nil); !errors.Is(err, solidgo.ErrUnknownCapability) {
		t.Errorf("unknown capability: err = %v", err)
	}
	for _, in := range []string{`{"id":"m1","extra":1}`, `{"id":1}`, `{"id":"a"} {}`, `{`} {
		if _, err := app.Call(ctx, "machine.get", json.RawMessage(in)); !errors.Is(err, solidgo.ErrBadInput) {
			t.Errorf("input %s: err = %v, want ErrBadInput", in, err)
		}
	}
	if _, err := app.Call(ctx, "machine.get", json.RawMessage(`{"id":"missing"}`)); err == nil || errors.Is(err, solidgo.ErrBadInput) {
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
	ctx := context.Background()
	req := func(user string) *http.Request {
		r := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/machines/m1", http.NoBody)
		if user != "" {
			r.Header.Set("X-User", user)
		}
		return r
	}

	tests := []struct {
		name string
		user string
		rule string
		want solidgo.Outcome
	}{
		{"allow", "ana", `{"session":"required"}`, solidgo.Outcome{Kind: solidgo.DecisionAllow, Context: authCtx{Viewer: "ana"}}},
		{"redirect", "", `{"session":"required"}`, solidgo.Outcome{Kind: solidgo.DecisionRedirect, Location: "/login?next=/machines/m1", Status: http.StatusFound}},
		{"status", "", `{"session":"forbidden"}`, solidgo.Outcome{Kind: solidgo.DecisionStatus, Status: http.StatusForbidden}},
		{"no rule", "", ``, solidgo.Outcome{Kind: solidgo.DecisionAllow, Context: authCtx{}}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := app.RunMiddleware(ctx, "auth", req(tt.user), nil, json.RawMessage(tt.rule))
			if err != nil {
				t.Fatal(err)
			}
			if got != tt.want {
				t.Errorf("got %+v, want %+v", got, tt.want)
			}
		})
	}

	if _, err := app.RunMiddleware(ctx, "nope", req(""), nil, nil); !errors.Is(err, solidgo.ErrUnknownMiddleware) {
		t.Errorf("unknown middleware: err = %v", err)
	}
	if _, err := app.RunMiddleware(ctx, "auth", req(""), nil, json.RawMessage(`{"bogus":1}`)); !errors.Is(err, solidgo.ErrBadInput) {
		t.Errorf("bad rule: err = %v", err)
	}
}

func TestMiddlewareRejectsBadDecisions(t *testing.T) {
	app := solidgo.New(nil)
	solidgo.Middleware(app, "bad-redirect", func(context.Context, solidgo.MiddlewareReq[struct{}]) (solidgo.Decision[struct{}], error) {
		return solidgo.Redirect[struct{}](""), nil
	})
	solidgo.Middleware(app, "bad-status", func(context.Context, solidgo.MiddlewareReq[struct{}]) (solidgo.Decision[struct{}], error) {
		return solidgo.Status[struct{}](http.StatusOK), nil
	})
	wantErr := errors.New("boom")
	solidgo.Middleware(app, "fails", func(context.Context, solidgo.MiddlewareReq[struct{}]) (solidgo.Decision[struct{}], error) {
		return solidgo.Decision[struct{}]{}, wantErr
	})
	r := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/", http.NoBody)
	for _, name := range []string{"bad-redirect", "bad-status"} {
		if _, err := app.RunMiddleware(context.Background(), name, r, nil, nil); err == nil {
			t.Errorf("%s: want error", name)
		}
	}
	if _, err := app.RunMiddleware(context.Background(), "fails", r, nil, nil); !errors.Is(err, wantErr) {
		t.Errorf("fails: err = %v", err)
	}
}

func TestDecision(t *testing.T) {
	d := solidgo.Redirect[int]("/x")
	if d.Kind() != solidgo.DecisionRedirect || d.Location() != "/x" || d.StatusCode() != http.StatusFound {
		t.Errorf("Redirect = %v %q %d", d.Kind(), d.Location(), d.StatusCode())
	}
	if a := solidgo.Allow(7); a.Kind() != solidgo.DecisionAllow || a.Context() != 7 {
		t.Errorf("Allow = %v %v", a.Kind(), a.Context())
	}
	for k, want := range map[solidgo.DecisionKind]string{
		solidgo.DecisionAllow: "allow", solidgo.DecisionRedirect: "redirect", solidgo.DecisionStatus: "status", 9: "DecisionKind(9)",
	} {
		if k.String() != want {
			t.Errorf("%d.String() = %q, want %q", int(k), k.String(), want)
		}
	}
}

func TestRegistrationPanics(t *testing.T) {
	app := newTestApp(t)
	cases := map[string]func(){
		"duplicate loader": func() {
			solidgo.Loader(app, "machine.get", func(context.Context, struct{}) (int, error) { return 0, nil })
		},
		"duplicate middleware": func() {
			solidgo.Middleware(app, "auth", func(context.Context, solidgo.MiddlewareReq[struct{}]) (solidgo.Decision[struct{}], error) {
				return solidgo.Allow(struct{}{}), nil
			})
		},
		"invalid name": func() {
			solidgo.Loader(app, "has space", func(context.Context, struct{}) (int, error) { return 0, nil })
		},
		"nil func": func() {
			solidgo.Loader[struct{}, int](app, "nil.func", nil)
		},
		"bad dev proxy": func() { solidgo.New(nil, solidgo.WithDevProxy("localhost:5173")) },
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

func TestIntrospection(t *testing.T) {
	app := newTestApp(t)
	caps := app.Capabilities()
	if len(caps) != 2 || caps[0].Name != "graphql" || caps[1].Name != "machine.get" {
		t.Fatalf("Capabilities = %+v", caps)
	}
	if caps[0].Kind != solidgo.KindCapability || caps[1].Kind != solidgo.KindLoader {
		t.Errorf("kinds = %s, %s", caps[0].Kind, caps[1].Kind)
	}
	if caps[1].Input.Name() != "machineInput" || caps[1].Output.Name() != "machine" {
		t.Errorf("machine.get types = %v -> %v", caps[1].Input, caps[1].Output)
	}
	mws := app.Middlewares()
	if len(mws) != 1 || mws[0].Rule.Name() != "authRule" || mws[0].Context.Name() != "authCtx" {
		t.Errorf("Middlewares = %+v", mws)
	}
}

func TestViews(t *testing.T) {
	app := solidgo.New(nil)
	r := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/machines/m1?p=/peek/x", http.NoBody)
	if got := app.Views(r); len(got) != 1 || got[0] != (solidgo.ViewRequest{Name: "page", Path: "/machines/m1"}) {
		t.Errorf("default Views = %+v", got)
	}
	app.ResolveViews(func(r *http.Request) []solidgo.ViewRequest {
		views := []solidgo.ViewRequest{{Name: "page", Path: r.URL.Path}}
		if p := r.URL.Query().Get("p"); p != "" {
			views = append(views, solidgo.ViewRequest{Name: "peek", Path: p})
		}
		return views
	})
	if got := app.Views(r); len(got) != 2 || got[1].Path != "/peek/x" {
		t.Errorf("resolved Views = %+v", got)
	}
}

// fakeRuntime records the request it got and writes a fixed body.
type fakeRuntime struct {
	got  solidgo.RenderRequest
	body string
	err  error
}

func (f *fakeRuntime) Render(ctx context.Context, req solidgo.RenderRequest, loader solidgo.LoaderFunc, out io.Writer) error {
	f.got = req
	if f.body != "" {
		v, err := loader(ctx, "machine.get", json.RawMessage(`{"id":"m1"}`))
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
	app := newTestApp(t, solidgo.WithRuntime(rt), solidgo.WithBuildID("b1"))
	h := app.Handler()

	rec := serve(t, h, http.MethodGet, "/machines/m1?tab=logs")
	if rec.Code != http.StatusOK || rec.Body.String() != `<p>{"id":"m1","online":true}` {
		t.Fatalf("GET = %d %q", rec.Code, rec.Body.String())
	}
	if rec.Header().Get(solidgo.HeaderBuildID) != "b1" {
		t.Errorf("build ID header = %q", rec.Header().Get(solidgo.HeaderBuildID))
	}
	if ct := rec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "text/html") {
		t.Errorf("Content-Type = %q", ct)
	}
	want := solidgo.RenderRequest{URL: "/machines/m1?tab=logs", BuildID: "b1", Views: []solidgo.ViewRequest{{Name: "page", Path: "/machines/m1"}}}
	if rt.got.URL != want.URL || rt.got.BuildID != want.BuildID || len(rt.got.Views) != 1 || rt.got.Views[0] != want.Views[0] {
		t.Errorf("RenderRequest = %+v", rt.got)
	}

	if rec := serve(t, h, http.MethodPost, "/"); rec.Code != http.StatusMethodNotAllowed {
		t.Errorf("POST = %d", rec.Code)
	}
}

func TestHandlerRenderError(t *testing.T) {
	// Nothing written yet: the error becomes a 500.
	app := solidgo.New(nil, solidgo.WithRuntime(&fakeRuntime{err: errors.New("boom")}))
	if rec := serve(t, app.Handler(), http.MethodGet, "/"); rec.Code != http.StatusInternalServerError {
		t.Errorf("code = %d", rec.Code)
	}
	// Body already streaming: the status stays 200 and the body is kept.
	app = newTestApp(t, solidgo.WithRuntime(&fakeRuntime{body: "<p>", err: errors.New("late")}))
	rec := serve(t, app.Handler(), http.MethodGet, "/")
	if rec.Code != http.StatusOK || !strings.HasPrefix(rec.Body.String(), "<p>") {
		t.Errorf("late error = %d %q", rec.Code, rec.Body.String())
	}
}

func TestHandlerWithoutRuntime(t *testing.T) {
	h := solidgo.New(nil).Handler()
	if rec := serve(t, h, http.MethodGet, "/"); rec.Code != http.StatusServiceUnavailable {
		t.Errorf("page = %d", rec.Code)
	}
	if rec := serve(t, h, http.MethodGet, "/_client/client.js"); rec.Code != http.StatusNotFound {
		t.Errorf("client without webFS = %d", rec.Code)
	}
	rec := serve(t, h, http.MethodGet, "/_data?path=/")
	if rec.Code != http.StatusNotImplemented || !strings.Contains(rec.Body.String(), solidgo.CodeNotImplemented) {
		t.Errorf("/_data = %d %q", rec.Code, rec.Body.String())
	}
}

func TestHandlerClientAssets(t *testing.T) {
	webFS := fstest.MapFS{"client/client.js": {Data: []byte("console.log(1)")}}
	h := solidgo.New(webFS).Handler()
	rec := serve(t, h, http.MethodGet, "/_client/client.js")
	if rec.Code != http.StatusOK || rec.Body.String() != "console.log(1)" {
		t.Errorf("asset = %d %q", rec.Code, rec.Body.String())
	}
	if rec := serve(t, h, http.MethodGet, "/_client/missing.js"); rec.Code != http.StatusNotFound {
		t.Errorf("missing asset = %d", rec.Code)
	}
}

func TestHandlerDevProxy(t *testing.T) {
	vite := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, "vite:"+r.URL.Path)
	}))
	defer vite.Close()

	srv := httptest.NewServer(solidgo.New(nil, solidgo.WithDevProxy(vite.URL)).Handler())
	defer srv.Close()

	req, err := http.NewRequestWithContext(context.Background(), http.MethodGet, srv.URL+"/_client/src/app.tsx", http.NoBody)
	if err != nil {
		t.Fatal(err)
	}
	resp, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	if string(body) != "vite:/_client/src/app.tsx" {
		t.Errorf("proxied body = %q", body)
	}
}

func readManifest(t *testing.T, path string) *solidgo.RouteManifest {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	m, err := solidgo.ParseRouteManifest(b)
	if err != nil {
		t.Fatal(err)
	}
	return m
}

func readStream(t *testing.T, path string) []solidgo.DataStreamFrame {
	t.Helper()
	f, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = f.Close() }()
	frames, err := solidgo.ParseDataStream(f)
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
	if !ok || r.Path != "/machines/{id}" || r.Data["summary"].Capability != "machine.get" || string(r.Meta["auth"]) == "" {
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
		"bad capability":    `{"version":1,"routes":[{"id":"a","path":"/","module":"p","data":{"x":{"capability":""}}}]}`,
		"unknown param ref": `{"version":1,"routes":[{"id":"a","path":"/{id}","params":["id"],"module":"p","data":{"x":{"capability":"c","input":{"id":{"$param":"nope"}}}}}]}`,
		"empty data key":    `{"version":1,"routes":[{"id":"a","path":"/","module":"p","data":{"":{"capability":"c"}}}]}`,
	}
	for name, in := range tests {
		t.Run(name, func(t *testing.T) {
			if _, err := solidgo.ParseRouteManifest([]byte(in)); err == nil {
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
	if frames[0].Params["id"] != "m1" || frames[1].Error == nil || frames[1].Error.Code != solidgo.ErrCodeTimeout {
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
		"redirect":       match + `{"type":"redirect","location":"/auth/login?next=/a"}`,
		"status":         match + `{"type":"status","status":403}` + "\n",
		"status 503":     match + `{"type":"status","status":503}`,
	}
	for _, code := range solidgo.ErrorCodes() {
		ok["code "+string(code)] = match + `{"type":"data","key":"a","ok":false,"error":{"code":"` + string(code) + `"}}` + "\n" + done
	}
	for name, in := range ok {
		t.Run(name, func(t *testing.T) {
			if _, err := solidgo.ParseDataStream(strings.NewReader(in)); err != nil {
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
		"data then redirect":  match + `{"type":"data","key":"a","ok":true,"data":1}` + "\n" + `{"type":"redirect","location":"/x"}`,
		"two status frames":   match + `{"type":"status","status":403}` + "\n" + `{"type":"status","status":403}`,
	}
	for name, in := range bad {
		t.Run(name, func(t *testing.T) {
			if _, err := solidgo.ParseDataStream(strings.NewReader(in)); err == nil {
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
		"missing key":   {match + sum + done, false},
		"extra key":     {match + sum + det + `{"type":"data","key":"x","ok":true,"data":3}` + "\n" + done, false},
		"unknown route": {`{"type":"match","buildId":"b","route":"nope"}` + "\n" + done, false},
		"missing param": {`{"type":"match","buildId":"b","route":"machines-detail"}` + "\n" + sum + det + done, false},
		"extra param":   {`{"type":"match","buildId":"b","route":"machines-detail","params":{"id":"m1","x":"y"}}` + "\n" + sum + det + done, false},
		"redirect":      {match + `{"type":"redirect","location":"/login"}`, true},
		"status":        {match + `{"type":"status","status":403}`, true},
		"denied nope":   {`{"type":"match","buildId":"b","route":"nope"}` + "\n" + `{"type":"status","status":403}`, false},
	}
	for name, tt := range tests {
		t.Run(name, func(t *testing.T) {
			frames, err := solidgo.ParseDataStream(strings.NewReader(tt.in))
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
	types := map[solidgo.FrameType]bool{}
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
	for _, want := range []solidgo.FrameType{solidgo.FrameMatch, solidgo.FrameData, solidgo.FrameDone, solidgo.FrameRedirect, solidgo.FrameStatus} {
		if !types[want] {
			t.Errorf("no fixture has a %q frame", want)
		}
	}

	b, err := os.ReadFile(filepath.Join(dir, "error-codes.json"))
	if err != nil {
		t.Fatal(err)
	}
	var codes []solidgo.ErrorCode
	if err := json.Unmarshal(b, &codes); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(codes, solidgo.ErrorCodes()) {
		t.Errorf("contract/error-codes.json = %v, Go has %v", codes, solidgo.ErrorCodes())
	}
}
