package gosolid_test

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/lunarhue/gosolid/go/gosolid"
)

func TestClientAssetETag(t *testing.T) {
	js := []byte("console.log(1)")
	webFS := fstest.MapFS{
		"client/client.js":           {Data: js},
		"client/assets/main-Ab3x.js": {Data: []byte("hashed")},
	}
	h := mustNew(t, gosolid.WithDist(webFS))

	sum := sha256.Sum256(js)
	wantETag := `"` + base64.RawURLEncoding.EncodeToString(sum[:]) + `"`
	rec := serve(t, h, http.MethodGet, "/_client/client.js")
	if rec.Code != http.StatusOK || rec.Body.String() != string(js) {
		t.Fatalf("asset = %d %q", rec.Code, rec.Body.String())
	}
	hdr := rec.Header()
	if hdr.Get("ETag") != wantETag {
		t.Errorf("ETag = %q, want %q", hdr.Get("ETag"), wantETag)
	}
	if hdr.Get("X-Content-Type-Options") != "nosniff" {
		t.Errorf("nosniff = %q", hdr.Get("X-Content-Type-Options"))
	}
	if cc := hdr.Get("Cache-Control"); cc != "public, max-age=0, must-revalidate" {
		t.Errorf("entry Cache-Control = %q", cc)
	}
	if ct := hdr.Get("Content-Type"); !strings.Contains(ct, "javascript") {
		t.Errorf("Content-Type = %q", ct)
	}

	r := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/_client/client.js", http.NoBody)
	r.Header.Set("If-None-Match", wantETag)
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, r)
	if rec.Code != http.StatusNotModified || rec.Body.Len() != 0 {
		t.Errorf("If-None-Match = %d %q", rec.Code, rec.Body.String())
	}
	if rec.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Error("304 lacks nosniff")
	}

	rec = serve(t, h, http.MethodGet, "/_client/assets/main-Ab3x.js")
	if cc := rec.Header().Get("Cache-Control"); rec.Code != http.StatusOK || cc != "public, max-age=31536000, immutable" {
		t.Errorf("hashed asset = %d, Cache-Control %q", rec.Code, cc)
	}
	for _, target := range []string{"/_client/", "/_client/assets/", "/_client/assets", "/_client/missing.js"} {
		if rec := serve(t, h, http.MethodGet, target); rec.Code != http.StatusNotFound {
			t.Errorf("%s = %d", target, rec.Code)
		}
	}
	if rec := serve(t, h, http.MethodPost, "/_client/client.js"); rec.Code != http.StatusMethodNotAllowed {
		t.Errorf("POST = %d", rec.Code)
	}
}

// scriptRuntime calls each capability in calls through the loader and
// writes "<cap>=<result or error>;" for each.
type scriptRuntime struct {
	calls []string
	err   error
	got   gosolid.RenderRequest
}

func (s *scriptRuntime) Render(ctx context.Context, req gosolid.RenderRequest, loader gosolid.LoaderFunc, out io.Writer) error {
	s.got = req
	if s.err != nil {
		return s.err
	}
	for _, c := range s.calls {
		v, err := loader(ctx, c, json.RawMessage(`{"id":"m1"}`))
		res := mustString(v)
		if err != nil {
			res = "error"
			if errors.Is(err, gosolid.ErrUndeclaredCapability) {
				res = "undeclared"
			}
		}
		if _, err := fmt.Fprintf(out, "%s=%s;", c, res); err != nil {
			return err
		}
	}
	return nil
}

func (*scriptRuntime) Close() error { return nil }

const ssrRoutes = `{"version":1,"routes":[
  {"id":"machine","path":"/machines/{id}","params":["id"],"module":"m","layouts":[],"meta":{},
   "data":{"m":{"capability":"machine.get","input":{"id":{"$param":"id"}}}}},
  {"id":"plain","path":"/plain","params":[],"module":"p","layouts":[],"meta":{},"data":{}},
  {"id":"not-found","path":"/404","params":[],"module":"nf","layouts":[],"meta":{},
   "data":{"q":{"capability":"graphql"}}}
]}`

func newSSRApp(t *testing.T, routes string, rt gosolid.Runtime) *gosolid.App {
	t.Helper()
	app := mustNew(t, gosolid.WithDist(fstest.MapFS{"routes.json": {Data: []byte(routes)}}), gosolid.WithRuntime(rt), gosolid.WithBuildID("b7"))
	app.Handle("machine.get", gosolid.NewLoader(func(_ context.Context, in machineInput) (machine, error) {
		return machine{ID: in.ID, Online: true}, nil
	}))
	app.Handle("graphql", gosolid.NewCapability(func(context.Context, machineInput) (json.RawMessage, error) {
		return json.RawMessage(`"gql"`), nil
	}))
	return app
}

func TestRenderNotFound(t *testing.T) {
	rt := &scriptRuntime{calls: []string{"graphql"}}
	app := newSSRApp(t, ssrRoutes, rt)
	rec := serve(t, app, http.MethodGet, "/nowhere")
	if rec.Code != http.StatusNotFound || rec.Body.String() != `graphql="gql";` {
		t.Fatalf("unmatched = %d %q", rec.Code, rec.Body.String())
	}
	if ct := rec.Header().Get("Content-Type"); ct != "text/html; charset=utf-8" {
		t.Errorf("Content-Type = %q", ct)
	}
	if rec.Header().Get(gosolid.HeaderBuildID) != "b7" {
		t.Errorf("X-Build-ID = %q", rec.Header().Get(gosolid.HeaderBuildID))
	}
	if rt.got.URL != "/nowhere" {
		t.Errorf("rendered %q", rt.got.URL)
	}

	// A peek view no route matches renders not-found without making the
	// page a 404.
	app.ResolveViews(func(r *http.Request) []gosolid.ViewRequest {
		return []gosolid.ViewRequest{{Name: "page", Path: r.URL.EscapedPath()}, {Name: "peek", Path: "/nowhere"}}
	})
	rt.calls = []string{"machine.get", "graphql"}
	rec = serve(t, app, http.MethodGet, "/machines/m1")
	if rec.Code != http.StatusOK || rec.Body.String() != `machine.get={"id":"m1","online":true};graphql="gql";` {
		t.Errorf("unmatched peek = %d %q", rec.Code, rec.Body.String())
	}

	// No not-found route: a plain 404 and the runtime never runs.
	noNF := `{"version":1,"routes":[{"id":"plain","path":"/plain","params":[],"module":"p","layouts":[],"meta":{},"data":{}}]}`
	rt = &scriptRuntime{}
	app = newSSRApp(t, noNF, rt)
	rec = serve(t, app, http.MethodGet, "/nowhere")
	if rec.Code != http.StatusNotFound || rt.got.URL != "" {
		t.Errorf("no not-found route = %d, rendered %q", rec.Code, rt.got.URL)
	}
	if strings.HasPrefix(rec.Header().Get("Content-Type"), "text/html") {
		t.Errorf("plain 404 Content-Type = %q", rec.Header().Get("Content-Type"))
	}
}

func TestRenderScopedLoader(t *testing.T) {
	secretCalls := 0
	rt := &scriptRuntime{calls: []string{"machine.get", "graphql", "nope"}}
	app := newSSRApp(t, ssrRoutes, rt)
	app.Handle("admin.secret", gosolid.NewLoader(func(context.Context, struct{}) (string, error) {
		secretCalls++
		return "secret", nil
	}))
	rec := serve(t, app, http.MethodGet, "/machines/m1")
	want := `machine.get={"id":"m1","online":true};graphql=undeclared;nope=undeclared;`
	if rec.Code != http.StatusOK || rec.Body.String() != want {
		t.Errorf("machine page = %d %q", rec.Code, rec.Body.String())
	}

	rt.calls = []string{"admin.secret"}
	rec = serve(t, app, http.MethodGet, "/plain")
	if rec.Body.String() != "admin.secret=undeclared;" || secretCalls != 0 {
		t.Errorf("undeclared registered capability = %q, ran %d times", rec.Body.String(), secretCalls)
	}
}

type busyErr struct{}

func (busyErr) Error() string { return "all engines busy" }
func (busyErr) Busy() bool    { return true }

func TestRenderBusy(t *testing.T) {
	for _, err := range []error{
		busyErr{},
		fmt.Errorf("render: %w", busyErr{}),
		fmt.Errorf("pool: %w", gosolid.ErrRuntimeBusy),
	} {
		rec := serve(t, newSSRApp(t, ssrRoutes, &scriptRuntime{err: err}), http.MethodGet, "/plain")
		if rec.Code != http.StatusServiceUnavailable || rec.Header().Get("Retry-After") != "1" {
			t.Errorf("%v: %d Retry-After=%q", err, rec.Code, rec.Header().Get("Retry-After"))
		}
		if strings.Contains(rec.Body.String(), "engines") {
			t.Errorf("%v: body leaks the error: %q", err, rec.Body.String())
		}
	}
	rec := serve(t, newSSRApp(t, ssrRoutes, &scriptRuntime{err: errors.New("boom")}), http.MethodGet, "/plain")
	if rec.Code != http.StatusInternalServerError || rec.Header().Get("Retry-After") != "" {
		t.Errorf("plain error = %d Retry-After=%q", rec.Code, rec.Header().Get("Retry-After"))
	}
}

func TestRenderErrorDevAndProd(t *testing.T) {
	jsErr := errors.New("quickjs: Error: bad <script>alert(1)</script> & \"quote\"\n    at Page (/app/src/routes/page.tsx:3:9)\n    at render (ssr.js:10:2)")
	newApp := func(t *testing.T, log io.Writer, opts ...gosolid.Option) *gosolid.App {
		t.Helper()
		opts = append([]gosolid.Option{
			gosolid.WithDist(fstest.MapFS{"routes.json": {Data: []byte(ssrRoutes)}}),
			gosolid.WithRuntime(&scriptRuntime{err: jsErr}),
			gosolid.WithLogger(gosolid.LoggerConfig{
				Handler:            slog.NewTextHandler(log, nil),
				DisableRequestLogs: true,
			}),
		}, opts...)
		app, err := gosolid.New(opts...)
		if err != nil {
			t.Fatalf("gosolid.New: %v", err)
		}
		return app
	}

	t.Run("prod", func(t *testing.T) {
		var log strings.Builder
		rec := serve(t, newApp(t, &log), http.MethodGet, "/plain")
		if rec.Code != http.StatusInternalServerError {
			t.Fatalf("status = %d", rec.Code)
		}
		if body := rec.Body.String(); body != "Internal Server Error\n" {
			t.Errorf("body = %q, want the opaque status text", body)
		}
		if ct := rec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "text/plain") {
			t.Errorf("Content-Type = %q", ct)
		}
		if !strings.Contains(log.String(), "render failed") || !strings.Contains(log.String(), "alert(1)") {
			t.Errorf("server log misses the error: %s", log.String())
		}
	})

	t.Run("dev", func(t *testing.T) {
		var log strings.Builder
		devSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == gosolid.DevRoutesPath {
				w.Header().Set("Content-Type", "application/json")
				_, _ = io.WriteString(w, ssrRoutes)
				return
			}
			w.WriteHeader(http.StatusNoContent)
		}))
		t.Cleanup(devSrv.Close)
		rec := serve(t, newApp(t, &log, gosolid.WithDevProxy(devSrv.URL)), http.MethodGet, "/plain?q=<x>")
		if rec.Code != http.StatusInternalServerError {
			t.Fatalf("status = %d", rec.Code)
		}
		if ct := rec.Header().Get("Content-Type"); ct != "text/html; charset=utf-8" {
			t.Errorf("Content-Type = %q", ct)
		}
		body := rec.Body.String()
		for _, want := range []string{
			"<!doctype html>",
			`import { ErrorOverlay, createHotContext } from "/@vite/client";`,
			gosolid.DevSourceChangedEvent,
			"Route <code>plain</code>",
			"quickjs: Error: bad &lt;script&gt;alert(1)&lt;/script&gt; &amp; &#34;quote&#34;",
			"at Page (/app/src/routes/page.tsx:3:9)",
			// The URL's query is escaped too.
			"/plain?q=&lt;x&gt;",
			// In the module script the error is JSON with no raw markup.
			`"message":"quickjs: Error: bad \u003cscript\u003ealert(1)\u003c/script\u003e \u0026 \"quote\""`,
			`"id":"plain"`,
			`"plugin":"gosolid:ssr"`,
		} {
			if !strings.Contains(body, want) {
				t.Errorf("body misses %q:\n%s", want, body)
			}
		}
		if strings.Contains(body, "<script>alert(1)") || strings.Contains(body, "<x>") {
			t.Errorf("body has unescaped input:\n%s", body)
		}
		if !strings.Contains(log.String(), "render failed") {
			t.Errorf("server log misses the error: %s", log.String())
		}
	})
}
