package gosolid_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strconv"
	"sync"
	"testing"

	"github.com/lunarhue/gosolid/go/gosolid"
)

// parallelRuntime loads the data of every capability in calls at once, then writes
// "ok" once each has returned. With late set, it writes and flushes first
// and calls the loaders after, as a <Loading> boundary would.
type parallelRuntime struct {
	calls []string
	late  bool
	fail  error
}

func (p *parallelRuntime) Render(ctx context.Context, _ gosolid.RenderRequest, data gosolid.DataFunc, out io.Writer) error {
	if p.late {
		if _, err := io.WriteString(out, "shell;"); err != nil {
			return err
		}
		if f, ok := out.(http.Flusher); ok {
			f.Flush()
		}
	}
	var wg sync.WaitGroup
	// responseApp declares calls[i] under the key "d<i>".
	for i := range p.calls {
		wg.Go(func() { _, _ = data(ctx, 0, "d"+strconv.Itoa(i)) })
	}
	wg.Wait()
	if p.fail != nil {
		return p.fail
	}
	_, err := io.WriteString(out, "ok")
	return err
}

func (*parallelRuntime) Close() error { return nil }

func responseApp(t *testing.T, caps []string, rt gosolid.Runtime, mw gosolid.Interceptor) *gosolid.App {
	t.Helper()
	data := map[string]any{}
	for i, c := range caps {
		data["d"+strconv.Itoa(i)] = map[string]any{"capability": c}
	}
	meta := map[string]any{}
	if mw != nil {
		meta["auth"] = true
	}
	routes := map[string]any{"version": 1, "routes": []any{map[string]any{
		"id": "page", "path": "/page", "params": []string{}, "module": "p",
		"layouts": []string{}, "meta": meta, "data": data,
	}}}
	b, err := json.Marshal(routes)
	if err != nil {
		t.Fatal(err)
	}
	app := newSSRApp(t, string(b), rt)
	if mw != nil {
		app.Use("auth", mw)
	}
	return app
}

func handle(app *gosolid.App, name string, f func(ctx context.Context) error) {
	app.Handle(name, gosolid.NewLoaderNoInput(func(ctx context.Context) (string, error) {
		return name, f(ctx)
	}))
}

func TestLoaderStatusSetsRenderStatus(t *testing.T) {
	rt := &parallelRuntime{calls: []string{"missing"}}
	app := responseApp(t, rt.calls, rt, nil)
	handle(app, "missing", func(context.Context) error {
		return fmt.Errorf("no such machine: %w", gosolid.Status(http.StatusNotFound))
	})
	rec := serve(t, app, http.MethodGet, "/page")
	if rec.Code != http.StatusNotFound || rec.Body.String() != "ok" {
		t.Fatalf("got %d %q, want 404 with the rendered page", rec.Code, rec.Body.String())
	}
	if ct := rec.Header().Get("Content-Type"); ct != "text/html; charset=utf-8" {
		t.Errorf("Content-Type = %q", ct)
	}
}

func TestErrNotFound(t *testing.T) {
	if !errors.Is(gosolid.Status(http.StatusNotFound), gosolid.ErrNotFound) {
		t.Error("Status(404) does not match ErrNotFound")
	}
	if errors.Is(gosolid.Status(http.StatusGone), gosolid.ErrNotFound) {
		t.Error("Status(410) matches ErrNotFound")
	}
	rt := &parallelRuntime{calls: []string{"missing"}}
	app := responseApp(t, rt.calls, rt, nil)
	handle(app, "missing", func(context.Context) error { return gosolid.ErrNotFound })
	if rec := serve(t, app, http.MethodGet, "/page"); rec.Code != http.StatusNotFound {
		t.Errorf("ErrNotFound loader = %d, want 404", rec.Code)
	}
}

func TestLoaderStatusWhenRenderFails(t *testing.T) {
	rt := &parallelRuntime{calls: []string{"missing"}, fail: errors.New("boom")}
	app := responseApp(t, rt.calls, rt, nil)
	handle(app, "missing", func(context.Context) error { return gosolid.ErrNotFound })
	rec := serve(t, app, http.MethodGet, "/page")
	if rec.Code != http.StatusNotFound {
		t.Errorf("failed render after a 404 stop = %d, want 404", rec.Code)
	}
}

func TestLoaderRedirect(t *testing.T) {
	rt := &parallelRuntime{calls: []string{"session"}}
	app := responseApp(t, rt.calls, rt, nil)
	handle(app, "session", func(context.Context) error { return gosolid.Redirect("/login?next=/page") })
	rec := serve(t, app, http.MethodGet, "/page")
	if rec.Code != http.StatusFound || rec.Header().Get("Location") != "/login?next=/page" {
		t.Fatalf("got %d Location %q", rec.Code, rec.Header().Get("Location"))
	}
	if rec.Body.Len() != 0 {
		t.Errorf("redirect body = %q, want empty", rec.Body.String())
	}
}

func TestLoaderBadControlIsAnError(t *testing.T) {
	rt := &parallelRuntime{calls: []string{"bad"}}
	app := responseApp(t, rt.calls, rt, nil)
	handle(app, "bad", func(context.Context) error {
		return &gosolid.RedirectError{Location: "//evil.example"}
	})
	rec := serve(t, app, http.MethodGet, "/page")
	if rec.Code != http.StatusInternalServerError || rec.Header().Get("Location") != "" {
		t.Errorf("hand-built unsafe redirect = %d Location %q", rec.Code, rec.Header().Get("Location"))
	}
}

func TestLoaderResponseHeaders(t *testing.T) {
	rt := &parallelRuntime{calls: []string{"cached"}}
	app := responseApp(t, rt.calls, rt, nil)
	handle(app, "cached", func(ctx context.Context) error {
		h := gosolid.ResponseHeader(ctx)
		if !h.Set("Cache-Control", "public, max-age=60") {
			t.Error("Set Cache-Control was dropped")
		}
		h.Add("Vary", "Cookie")
		if h.Set("Content-Type", "text/plain") || h.Set("content-length", "1") || h.Set("Location", "/x") {
			t.Error("a reserved header was accepted")
		}
		return nil
	})
	rec := serve(t, app, http.MethodGet, "/page")
	hdr := rec.Header()
	if rec.Code != http.StatusOK || hdr.Get("Cache-Control") != "public, max-age=60" || hdr.Get("Vary") != "Cookie" {
		t.Fatalf("got %d headers %v", rec.Code, hdr)
	}
	if hdr.Get("Content-Type") != "text/html; charset=utf-8" || hdr.Get("Location") != "" {
		t.Errorf("reserved headers changed: %v", hdr)
	}
}

func TestMiddlewareResponseHeaders(t *testing.T) {
	auth := gosolid.NewMiddleware(func(ctx context.Context, r *http.Request, _ bool) (string, string, error) {
		h := gosolid.ResponseHeader(ctx)
		h.Add("Set-Cookie", "session=; Max-Age=0")
		if r.URL.Query().Get("expired") != "" {
			return "", "", gosolid.Redirect("/login")
		}
		h.Set("X-User", "ada")
		return "ada", "ada", nil
	})
	rt := &parallelRuntime{}
	app := responseApp(t, nil, rt, auth)

	rec := serve(t, app, http.MethodGet, "/page")
	if rec.Code != http.StatusOK || rec.Header().Get("X-User") != "ada" {
		t.Errorf("pass = %d headers %v", rec.Code, rec.Header())
	}
	rec = serve(t, app, http.MethodGet, "/page?expired=1")
	if rec.Code != http.StatusFound || rec.Header().Get("Set-Cookie") != "session=; Max-Age=0" {
		t.Errorf("redirect = %d headers %v", rec.Code, rec.Header())
	}
}

func TestParallelLoaderHeaders(t *testing.T) {
	const n = 16
	caps := make([]string, n)
	for i := range caps {
		caps[i] = "cap" + strconv.Itoa(i)
	}
	rt := &parallelRuntime{calls: caps}
	app := responseApp(t, caps, rt, nil)
	for i, c := range caps {
		handle(app, c, func(ctx context.Context) error {
			h := gosolid.ResponseHeader(ctx)
			h.Add("X-Loader", c)
			h.Set("X-Loader-"+strconv.Itoa(i), "1")
			if i == n-1 {
				return gosolid.Status(http.StatusGone)
			}
			return nil
		})
	}
	rec := serve(t, app, http.MethodGet, "/page")
	if rec.Code != http.StatusGone {
		t.Errorf("status = %d, want 410", rec.Code)
	}
	if got := len(rec.Header().Values("X-Loader")); got != n {
		t.Errorf("X-Loader has %d values, want %d", got, n)
	}
	for i := range n {
		if rec.Header().Get("X-Loader-"+strconv.Itoa(i)) != "1" {
			t.Errorf("X-Loader-%d missing", i)
		}
	}
}

func TestLateStatusAndHeaders(t *testing.T) {
	rt := &parallelRuntime{calls: []string{"late"}, late: true}
	app := responseApp(t, rt.calls, rt, nil)
	dropped := make(chan bool, 1)
	handle(app, "late", func(ctx context.Context) error {
		dropped <- !gosolid.ResponseHeader(ctx).Set("X-Late", "1")
		return gosolid.Redirect("/login")
	})
	rec := serve(t, app, http.MethodGet, "/page")
	if rec.Code != http.StatusOK || rec.Body.String() != "shell;ok" {
		t.Errorf("got %d %q, want 200 with the whole page", rec.Code, rec.Body.String())
	}
	if !<-dropped {
		t.Error("Set after the shell flushed was accepted")
	}
	if rec.Header().Get("X-Late") != "" || rec.Header().Get("Location") != "" {
		t.Errorf("late headers leaked: %v", rec.Header())
	}
}

func TestResponseHeaderOutsideRender(t *testing.T) {
	h := gosolid.ResponseHeader(context.Background())
	if !h.Set("Cache-Control", "no-store") || h.Get("Cache-Control") != "no-store" {
		t.Error("ResponseHeader outside a render does not hold values")
	}
	if gosolid.ResponseHeader(context.Background()).Get("Cache-Control") != "" {
		t.Error("two calls outside a render share headers")
	}
}

// An http.Handler around the App may have set headers already. Add keeps
// them, as http.Header.Add does, and Set replaces them.
func TestResponseHeadersFromOuterHandler(t *testing.T) {
	type edit func(h *gosolid.ResponseHeaders)
	add := func(v string) edit { return func(h *gosolid.ResponseHeaders) { h.Add("Vary", v) } }
	set := func(v string) edit { return func(h *gosolid.ResponseHeaders) { h.Set("Vary", v) } }
	del := func(h *gosolid.ResponseHeaders) { h.Del("Vary") }
	for name, tc := range map[string]struct {
		middleware, loader []edit
		want               []string
	}{
		"untouched":              {want: []string{"X-Outer"}},
		"middleware adds":        {middleware: []edit{add("X-MW")}, want: []string{"X-Outer", "X-MW"}},
		"loader adds":            {loader: []edit{add("X-Loader")}, want: []string{"X-Outer", "X-Loader"}},
		"both add":               {middleware: []edit{add("X-MW")}, loader: []edit{add("X-Loader")}, want: []string{"X-Outer", "X-MW", "X-Loader"}},
		"set replaces":           {middleware: []edit{set("X-MW")}, want: []string{"X-MW"}},
		"set then add":           {middleware: []edit{set("X-MW")}, loader: []edit{add("X-Loader")}, want: []string{"X-MW", "X-Loader"}},
		"add then set":           {middleware: []edit{add("X-MW")}, loader: []edit{set("X-Loader")}, want: []string{"X-Loader"}},
		"del drops its own adds": {middleware: []edit{add("X-MW")}, loader: []edit{del}, want: []string{"X-Outer"}},
		"del undoes set":         {middleware: []edit{set("X-MW")}, loader: []edit{del}, want: []string{"X-Outer"}},
		"add after set and del":  {middleware: []edit{set("X-MW"), del}, loader: []edit{add("X-Loader")}, want: []string{"X-Outer", "X-Loader"}},
	} {
		t.Run(name, func(t *testing.T) {
			mw := gosolid.NewMiddleware(func(ctx context.Context, _ *http.Request, _ bool) (string, string, error) {
				for _, e := range tc.middleware {
					e(gosolid.ResponseHeader(ctx))
				}
				return "", "", nil
			})
			rt := &parallelRuntime{calls: []string{"cached"}}
			app := responseApp(t, rt.calls, rt, mw)
			handle(app, "cached", func(ctx context.Context) error {
				for _, e := range tc.loader {
					e(gosolid.ResponseHeader(ctx))
				}
				return nil
			})
			rec := serve(t, outerHeaders(app), http.MethodGet, "/page")
			if got := rec.Header().Values("Vary"); rec.Code != http.StatusOK || !slices.Equal(got, tc.want) {
				t.Errorf("got %d Vary %q, want %q", rec.Code, got, tc.want)
			}
			if got := rec.Header().Values("Set-Cookie"); !slices.Equal(got, []string{"outer=1"}) {
				t.Errorf("Set-Cookie = %q, want the outer cookie alone", got)
			}
		})
	}
}

// A redirect or status that stops the page keeps the outer cookies too.
func TestStoppedPageKeepsOuterCookies(t *testing.T) {
	for name, tc := range map[string]struct {
		middleware, loader error
		code               int
	}{
		"middleware redirect": {middleware: gosolid.Redirect("/login"), code: http.StatusFound},
		"middleware status":   {middleware: gosolid.Status(http.StatusForbidden), code: http.StatusForbidden},
		"loader redirect":     {loader: gosolid.Redirect("/login"), code: http.StatusFound},
		"loader status":       {loader: gosolid.Status(http.StatusGone), code: http.StatusGone},
	} {
		t.Run(name, func(t *testing.T) {
			mw := gosolid.NewMiddleware(func(ctx context.Context, _ *http.Request, _ bool) (string, string, error) {
				gosolid.ResponseHeader(ctx).Add("Set-Cookie", "inner=1")
				return "", "", tc.middleware
			})
			rt := &parallelRuntime{calls: []string{"cached"}}
			app := responseApp(t, rt.calls, rt, mw)
			handle(app, "cached", func(context.Context) error { return tc.loader })
			rec := serve(t, outerHeaders(app), http.MethodGet, "/page")
			if got := rec.Header().Values("Set-Cookie"); rec.Code != tc.code || !slices.Equal(got, []string{"outer=1", "inner=1"}) {
				t.Errorf("got %d Set-Cookie %q, want %d with both cookies", rec.Code, got, tc.code)
			}
		})
	}
}

func outerHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Add("Set-Cookie", "outer=1")
		w.Header().Add("Vary", "X-Outer")
		next.ServeHTTP(w, r)
	})
}
