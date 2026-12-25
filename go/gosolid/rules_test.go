package gosolid_test

import (
	"context"
	"net/http"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/lunarhue/gosolid/go/gosolid"
)

func TestRedirect(t *testing.T) {
	app := mustNew(t,
		gosolid.WithRedirect("/docs", "/docs/getting-started", http.StatusFound),
		gosolid.WithRedirect("/old-blog/{slug}", "/blog/{slug}", http.StatusMovedPermanently),
		gosolid.WithRedirect("/legacy/{path...}", "/archive/{path...}", http.StatusPermanentRedirect),
		gosolid.WithRedirect("/old/{path...}", "/new/{path}", http.StatusTemporaryRedirect),
		gosolid.WithRedirect("/ext/{path...}", "https://archive.example.com/{path}", http.StatusSeeOther),
		gosolid.WithRedirect("/home", "https://example.com", http.StatusFound),
		gosolid.WithRedirect("/search", "/find?src=old", http.StatusFound),
		gosolid.WithRedirect("/clean", "/landing?", http.StatusFound),
		gosolid.WithRedirect("/guide", "/docs/guide#install", http.StatusFound),
		gosolid.WithRedirect("/{a}/{b}/swap", "/{b}/{a}", http.StatusFound),
	)
	for _, tt := range []struct {
		target, want string
		status       int
	}{
		{"/docs", "/docs/getting-started", http.StatusFound},
		{"/docs?x=1&y=2", "/docs/getting-started?x=1&y=2", http.StatusFound},
		{"/old-blog/hello", "/blog/hello", http.StatusMovedPermanently},
		{"/old-blog/a%20b", "/blog/a%20b", http.StatusMovedPermanently},
		{"/legacy/a/b/c", "/archive/a/b/c", http.StatusPermanentRedirect},
		{"/legacy/", "/archive/", http.StatusPermanentRedirect},
		{"/old/x/y?q=1", "/new/x/y?q=1", http.StatusTemporaryRedirect},
		{"/ext/a/b?q=1", "https://archive.example.com/a/b?q=1", http.StatusSeeOther},
		{"/ext/@evil.com", "https://archive.example.com/@evil.com", http.StatusSeeOther},
		{"/home", "https://example.com", http.StatusFound},
		{"/search", "/find?src=old", http.StatusFound},
		{"/search?q=go&src=x", "/find?q=go&src=old", http.StatusFound},
		{"/search?q=a;b&src=x", "/find?q=a%3Bb&src=old", http.StatusFound},
		{"/clean?utm=1", "/landing", http.StatusFound},
		{"/guide?v=2", "/docs/guide?v=2#install", http.StatusFound},
		{"/one/two/swap", "/two/one", http.StatusFound},
	} {
		rec := serve(t, app, http.MethodGet, tt.target)
		if rec.Code != tt.status || rec.Header().Get("Location") != tt.want {
			t.Errorf("%s = %d %q, want %d %q", tt.target, rec.Code, rec.Header().Get("Location"), tt.status, tt.want)
		}
	}
	// No match: the request goes on to the page handler, which has no
	// runtime here.
	for _, target := range []string{"/docs/", "/docs/x", "/old-blog", "/old-blog/a/b", "/legacy", "/x/y/swap/z"} {
		if rec := serve(t, app, http.MethodGet, target); rec.Code != http.StatusServiceUnavailable || rec.Header().Get("Location") != "" {
			t.Errorf("%s = %d %q, want no redirect", target, rec.Code, rec.Header().Get("Location"))
		}
	}
	// Method doesn't matter.
	if rec := serve(t, app, http.MethodPost, "/old/x"); rec.Code != http.StatusTemporaryRedirect {
		t.Errorf("POST = %d", rec.Code)
	}
}

func TestRedirectStatuses(t *testing.T) {
	for _, status := range []int{301, 302, 303, 307, 308} {
		app := mustNew(t, gosolid.WithRedirect("/a", "/b", status))
		if rec := serve(t, app, http.MethodGet, "/a"); rec.Code != status || rec.Header().Get("Location") != "/b" {
			t.Errorf("%d: got %d %q", status, rec.Code, rec.Header().Get("Location"))
		}
	}
}

func TestRedirectOpenRedirect(t *testing.T) {
	app := mustNew(t,
		gosolid.WithRedirect("/go/{p...}", "/{p...}", http.StatusFound),
		gosolid.WithRedirect("/r/{p}", "/{p}", http.StatusFound),
		gosolid.WithRedirect("/ext/{p...}", "https://safe.example.com/{p}", http.StatusFound),
	)
	for _, target := range []string{
		"/r/%2F%2Fevil.com",
		"/r/%2Fevil.com",
		"/go/%2F%2Fevil.com",
		"/go/%2Fevil.com/x",
		"/r/%5Cevil.com",
		"/go/%5C%5Cevil.com",
		"/r/%0d%0aSet-Cookie:%20x=1",
		"/go/%2e%2e/admin",
		"//evil.com",
		"/%2F%2Fevil.com",
		"/\\evil.com",
	} {
		rec := serve(t, app, http.MethodGet, target)
		if loc := rec.Header().Get("Location"); rec.Code != http.StatusBadRequest || loc != "" {
			t.Errorf("%s = %d Location %q, want 400 and none", target, rec.Code, loc)
		}
	}
	// An unclean path is cleaned by the mux first, and the clean path's
	// redirect stays on the origin.
	rec := serve(t, app, http.MethodGet, "/go//evil.com")
	if loc := rec.Header().Get("Location"); rec.Code/100 != 3 || loc != "/go/evil.com" {
		t.Errorf("/go//evil.com = %d %q", rec.Code, loc)
	}
	rec = serve(t, app, http.MethodGet, "/go/evil.com")
	if loc := rec.Header().Get("Location"); loc != "/evil.com" {
		t.Errorf("/go/evil.com = %d %q", rec.Code, loc)
	}
}

func TestRedirectReservedPaths(t *testing.T) {
	webFS := fstest.MapFS{"client/client.js": {Data: []byte("js")}}
	app := mustNew(t, gosolid.WithDist(webFS),
		gosolid.WithRedirect("/{path...}", "https://new.example.com/{path}", http.StatusMovedPermanently))
	if rec := serve(t, app, http.MethodGet, "/about"); rec.Header().Get("Location") != "https://new.example.com/about" {
		t.Errorf("/about = %d %q", rec.Code, rec.Header().Get("Location"))
	}
	for _, target := range []string{"/_client/client.js", "/_data?path=/"} {
		if rec := serve(t, app, http.MethodGet, target); rec.Header().Get("Location") != "" {
			t.Errorf("%s redirected to %q", target, rec.Header().Get("Location"))
		}
	}
	// A rule that names a reserved path does match it.
	app = mustNew(t, gosolid.WithDist(webFS), gosolid.WithRedirect("/_client/{p...}", "https://cdn.example.com/{p}", http.StatusFound))
	if rec := serve(t, app, http.MethodGet, "/_client/client.js"); rec.Header().Get("Location") != "https://cdn.example.com/client.js" {
		t.Errorf("/_client/client.js = %d %q", rec.Code, rec.Header().Get("Location"))
	}
}

func TestRedirectObserved(t *testing.T) {
	var got []gosolid.RequestEvent
	app := mustNew(t,
		gosolid.WithRedirect("/a", "/b", http.StatusFound),
		gosolid.WithRequestObserver(func(_ context.Context, ev gosolid.RequestEvent) { got = append(got, ev) }))
	serve(t, app, http.MethodGet, "/a?x=1")
	if len(got) != 1 || got[0].Kind != gosolid.KindHTTP || got[0].Redirect != "/b?x=1" || got[0].Status != http.StatusFound || got[0].Path != "/a" {
		t.Errorf("events = %+v", got)
	}
}

func TestRedirectConfigErrors(t *testing.T) {
	for _, tt := range []struct {
		from, to string
		status   int
	}{
		{"/a", "/b", 0},
		{"/a", "/b", http.StatusOK},
		{"/a", "/b", http.StatusNotModified},
		{"/a", "/b", http.StatusNotFound},
		{"a", "/b", 302},
		{"", "/b", 302},
		{"/a/../b", "/b", 302},
		{"/a//b", "/b", 302},
		{"/a/./b", "/b", 302},
		{"/a?x=1", "/b", 302},
		{"/a\\b", "/b", 302},
		{"/a\nb", "/b", 302},
		{"/a/{b", "/b", 302},
		{"/a/x{b}", "/b", 302},
		{"/a/{b...}/c", "/b", 302},
		{"/{a}/{a}", "/b", 302},
		{"/{1a}", "/b", 302},
		{"/{$}", "/b", 302},
		{"/a", "", 302},
		{"/a", "b", 302},
		{"/a", "//evil.com", 302},
		{"/a", "/\\evil.com", 302},
		{"/a", "javascript:alert(1)", 302},
		{"/a", "ftp://example.com/", 302},
		{"/a", "https://user@example.com/", 302},
		{"/a", "https://", 302},
		{"/a", "/b\r\nSet-Cookie: x", 302},
		{"/a", "/x/../y", 302},
		{"/a/{p}", "/x/{q}", 302},
		{"/a/{p}", "/x/{p", 302},
		{"/a/{p}", "/x/p}", 302},
		{"/a/{p}", "https://{p}.example.com/", 302},
		{"/a/{p}", "https://example.com{p}", 302},
		{"/a/{p}", "/x?q={p}", 302},
		{"/a/{p}", "/x#{p}", 302},
	} {
		_, err := gosolid.New(gosolid.WithRedirect(tt.from, tt.to, tt.status))
		if err == nil || !strings.Contains(err.Error(), "gosolid[GS823]") {
			t.Errorf("WithRedirect(%q, %q, %d): err = %v, want GS823", tt.from, tt.to, tt.status, err)
		}
	}
}

const rewriteRoutes = `{"version":1,"routes":[
  {"id":"plan","path":"/plans/{tier}","params":["tier"],"module":"p","layouts":[],"meta":{},"data":{}},
  {"id":"user","path":"/users/{handle}","params":["handle"],"module":"u","layouts":[],"meta":{},"data":{}},
  {"id":"b","path":"/b","params":[],"module":"b","layouts":[],"meta":{},"data":{}},
  {"id":"c","path":"/c","params":[],"module":"c","layouts":[],"meta":{},"data":{}},
  {"id":"docs","path":"/docs/{rest...}","params":["rest"],"module":"d","layouts":[],"meta":{},"data":{}}
]}`

func newRewriteApp(t *testing.T, rt gosolid.Runtime, opts ...gosolid.Option) *gosolid.App {
	t.Helper()
	webFS := fstest.MapFS{
		"routes.json":            {Data: []byte(rewriteRoutes)},
		"client/robots-prod.txt": {Data: []byte("User-agent: *\nAllow: /")},
	}
	return mustNew(t, append([]gosolid.Option{gosolid.WithDist(webFS), gosolid.WithRuntime(rt)}, opts...)...)
}

func TestRewrite(t *testing.T) {
	rt := &scriptRuntime{}
	app := newRewriteApp(t, rt,
		gosolid.WithRewrite("/pricing", "/plans/pro"),
		gosolid.WithRewrite("/u/{handle}", "/users/{handle}"),
		gosolid.WithRewrite("/manual/{rest...}", "/docs/{rest...}"),
		gosolid.WithRewrite("/promo", "/plans/pro?ref=promo"),
		gosolid.WithRewrite("/robots.txt", "/robots-prod.txt"),
		gosolid.WithRewrite("/a", "/b"),
		gosolid.WithRewrite("/b", "/c"),
		gosolid.WithRewrite("/loop", "/loop"),
	)
	for _, tt := range []struct {
		target, url, route, param string
	}{
		{"/pricing", "/plans/pro", "plan", "pro"},
		{"/pricing?ref=nav", "/plans/pro?ref=nav", "plan", "pro"},
		{"/u/ana", "/users/ana", "user", "ana"},
		{"/u/a%20b", "/users/a%20b", "user", "a b"},
		{"/manual/x/y", "/docs/x/y", "docs", "x/y"},
		{"/promo?ref=x&q=1", "/plans/pro?q=1&ref=promo", "plan", "pro"},
		// One pass: /a becomes /b, which isn't rewritten again.
		{"/a", "/b", "b", ""},
		{"/b", "/c", "c", ""},
	} {
		rt.got = gosolid.RenderRequest{}
		rec := serve(t, app, http.MethodGet, tt.target)
		if rec.Code != http.StatusOK || rec.Header().Get("Location") != "" {
			t.Errorf("%s = %d Location %q", tt.target, rec.Code, rec.Header().Get("Location"))
			continue
		}
		if rt.got.URL != tt.url {
			t.Errorf("%s rendered URL %q, want %q", tt.target, rt.got.URL, tt.url)
		}
		if r := rt.got.Routes; len(r) != 1 || r[0].ID != tt.route {
			t.Errorf("%s rendered routes %+v, want %s", tt.target, r, tt.route)
		} else if tt.param != "" && !mapHas(r[0].Params, tt.param) {
			t.Errorf("%s params = %v, want %q", tt.target, r[0].Params, tt.param)
		}
	}
	// A rewrite into the client directory serves the file.
	rec := serve(t, app, http.MethodGet, "/robots.txt")
	if rec.Code != http.StatusOK || !strings.HasPrefix(rec.Body.String(), "User-agent") {
		t.Errorf("/robots.txt = %d %q", rec.Code, rec.Body.String())
	}
	// A rewrite to itself runs once and renders the not-found page.
	if rec := serve(t, app, http.MethodGet, "/loop"); rec.Code != http.StatusNotFound {
		t.Errorf("/loop = %d", rec.Code)
	}
}

func mapHas(m map[string]string, v string) bool {
	for _, got := range m {
		if got == v {
			return true
		}
	}
	return false
}

func TestRewriteUnsafeTarget(t *testing.T) {
	rt := &scriptRuntime{}
	app := newRewriteApp(t, rt,
		gosolid.WithRewrite("/r/{p}", "/{p}"),
		gosolid.WithRewrite("/s/{p}", "/__gosolid{p}"),
	)
	for _, target := range []string{"/r/%2F%2Fevil.com", "/r/%2Fx", "/s/%2Froutes.json"} {
		rt.got = gosolid.RenderRequest{}
		if rec := serve(t, app, http.MethodGet, target); rec.Code != http.StatusBadRequest || rt.got.URL != "" {
			t.Errorf("%s = %d, rendered %q", target, rec.Code, rt.got.URL)
		}
	}
}

func TestRewriteConfigErrors(t *testing.T) {
	for _, tt := range [][2]string{
		{"pricing", "/plans"},
		{"/a/../b", "/plans"},
		{"/a/{x", "/plans"},
		{"/a", "https://example.com/plans"},
		{"/a", "//example.com/plans"},
		{"/a", "plans"},
		{"/a", "/plans#top"},
		{"/a", "/x/../y"},
		{"/a", "/__gosolid/routes.json"},
		{"/a/{p}", "/x/{q}"},
		{"/a/{p}", "/x?q={p}"},
		{"/a", "/b\\c"},
	} {
		_, err := gosolid.New(gosolid.WithRewrite(tt[0], tt[1]))
		if err == nil || !strings.Contains(err.Error(), "gosolid[GS824]") {
			t.Errorf("WithRewrite(%q, %q): err = %v, want GS824", tt[0], tt[1], err)
		}
	}
}

func TestRulesRejectBadPath(t *testing.T) {
	rt := &scriptRuntime{}
	app := newRewriteApp(t, rt, gosolid.WithRewrite("/x/{p...}", "/docs/{p...}"))
	for _, target := range []string{"/x/%2e%2e/admin", "/x/a%5Cb", "/x/a%00b"} {
		if rec := serve(t, app, http.MethodGet, target); rec.Code != http.StatusBadRequest {
			t.Errorf("%s = %d, want 400", target, rec.Code)
		}
	}
}
