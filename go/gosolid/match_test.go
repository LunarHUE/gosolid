package gosolid_test

import (
	"encoding/json"
	"net/http"
	"slices"
	"testing"
	"testing/fstest"

	"github.com/lunarhue/gosolid/go/gosolid"
)

func TestMatcherParentPath(t *testing.T) {
	mx := mustMatcher(t, manifest(
		route("index", "/"),
		route("projects", "/projects"),
		route("project", "/projects/{id}", "id"),
		route("project-edit", "/projects/{id}/edit", "id"),
		route("a", "/a"),
		route("abc", "/a/b/c"),
		route("settings", "/settings/"),
		route("settings-tls", "/settings/tls"),
		optionalSplat("docs", "/docs/{slug...}", "slug"),
		route("files", "/files/{path...}", "path"),
	))
	tests := []struct{ path, want string }{
		{"/", ""},
		{"/projects", "/"},
		{"/projects/abc", "/projects"},
		{"/projects/abc/edit", "/projects/abc"},
		{"/projects/abc/edit/", "/projects/abc"},
		{"/projects/a%20b/edit", "/projects/a%20b"},
		{"/projects/a%2Fb/edit", "/projects/a%2Fb"},
		{"/projects/100%25/edit", "/projects/100%25"},
		{"/a/b/c", "/a"},                // /a/b has no page
		{"/settings/tls", "/settings/"}, // the parent only matches with its slash
		{"/docs", "/"},                  // an optional catch-all isn't its own parent...
		{"/docs/a/b", "/"},              // ...at any depth
		{"/files/x/y", "/"},
		{"/nowhere/deep", "/"}, // the path itself needn't match
		{"/%2e%2e/etc", ""},    // unsafe
		{"", ""},
	}
	for _, tt := range tests {
		if got := mx.ParentPath(tt.path); got != tt.want {
			t.Errorf("ParentPath(%q) = %q, want %q", tt.path, got, tt.want)
		}
	}

	// Without an index page, a top-level route has no parent.
	noIndex := mustMatcher(t, manifest(route("a", "/a"), route("abc", "/a/b/c")))
	for path, want := range map[string]string{"/a": "", "/a/b/c": "/a", "/": ""} {
		if got := noIndex.ParentPath(path); got != want {
			t.Errorf("no index: ParentPath(%q) = %q, want %q", path, got, want)
		}
	}

	// A root catch-all is a page wherever it matches, except above itself.
	rest := mustMatcher(t, manifest(optionalSplat("rest", "/{rest...}", "rest"), route("team", "/about/team")))
	for path, want := range map[string]string{"/about/team": "/about", "/x/y": "", "/": ""} {
		if got := rest.ParentPath(path); got != want {
			t.Errorf("root catch-all: ParentPath(%q) = %q, want %q", path, got, want)
		}
	}

	var nilMx *gosolid.Matcher
	if got := nilMx.ParentPath("/a/b"); got != "" {
		t.Errorf("nil matcher: ParentPath = %q", got)
	}
}

func TestMatchSharesNothing(t *testing.T) {
	r := route("project", "/projects/{id}", "id")
	r.Layouts = []string{"root.tsx"}
	r.Meta = map[string]json.RawMessage{"tag": json.RawMessage(`"page"`)}
	r.Data = map[string]gosolid.DataDescriptor{"p": {Capability: "project.get", Input: json.RawMessage(`{"id":{"$param":"id"}}`)}}
	mx := mustMatcher(t, manifest(r), gosolid.LayoutMeta("root.tsx", map[string]json.RawMessage{"tenant": json.RawMessage(`"acme"`)}))

	rm, ok, err := mx.Match("/projects/p1")
	if err != nil || !ok {
		t.Fatalf("Match = %v %v", ok, err)
	}
	rm.Params["id"] = "x"
	rm.Meta["tag"][1] = 'X'
	rm.Meta["tenant"][1] = 'X'
	rm.MetaOrder[0] = "x"
	rm.Route.Params[0] = "x"
	rm.Route.Layouts[0] = "x"
	rm.Route.Meta["tag"][1] = 'X'
	rm.Route.Meta["new"] = nil
	rm.Route.Data["p"].Input[0] = 'X'
	rm.Route.Data["q"] = gosolid.DataDescriptor{}

	again, _, _ := mx.Match("/projects/p1")
	if again.Params["id"] != "p1" ||
		string(again.Meta["tag"]) != `"page"` || string(again.Meta["tenant"]) != `"acme"` ||
		!slices.Equal(again.MetaOrder, []string{"tenant", "tag"}) ||
		!slices.Equal(again.Route.Params, []string{"id"}) ||
		!slices.Equal(again.Route.Layouts, []string{"root.tsx"}) ||
		string(again.Route.Meta["tag"]) != `"page"` || len(again.Route.Meta) != 1 ||
		string(again.Route.Data["p"].Input) != `{"id":{"$param":"id"}}` || len(again.Route.Data) != 1 {
		t.Errorf("changing a match changed the matcher: %+v", again)
	}
}

// matchRoutes has a project page, its edit overlay, which meta marks, and
// a not-found route.
const matchRoutes = `{"version":1,"routes":[
{"id":"index","path":"/","params":[],"module":"index","layouts":[],"meta":{},"data":{}},
{"id":"projects","path":"/projects","params":[],"module":"projects","layouts":[],"meta":{},"data":{}},
{"id":"project","path":"/projects/{id}","params":["id"],"module":"project","layouts":[],"meta":{},"data":{}},
{"id":"project-edit","path":"/projects/{id}/edit","params":["id"],"module":"edit","layouts":[],"meta":{"overlay":true},"data":{}},
{"id":"not-found","path":"/_not-found","params":[],"module":"nf","layouts":[],"meta":{},"data":{}}
]}`

// overlayViews renders a bare visit to an overlay route over its parent.
func overlayViews(app *gosolid.App) func(*http.Request) []gosolid.ViewRequest {
	return func(r *http.Request) []gosolid.ViewRequest {
		path := r.URL.EscapedPath()
		m, ok := app.Match(path)
		if !ok || m.Meta["overlay"] == nil || m.ParentPath == "" {
			return nil
		}
		return []gosolid.ViewRequest{{Name: gosolid.DefaultView, Path: m.ParentPath}, {Name: "overlay", Path: path}}
	}
}

func TestAppMatch(t *testing.T) {
	if _, ok := mustNew(t).Match("/"); ok {
		t.Error("an App without routes matched")
	}

	rt := &fakeRuntime{}
	app := mustNew(t, gosolid.WithDist(fstest.MapFS{"routes.json": {Data: []byte(matchRoutes)}}), gosolid.WithRuntime(rt))
	app.AllowClientMeta("overlay")

	m, ok := app.Match("/projects/a%20b/edit")
	if !ok || m.Route.ID != "project-edit" || m.Route.Path != "/projects/{id}/edit" ||
		m.Params["id"] != "a b" || string(m.Meta["overlay"]) != "true" || m.ParentPath != "/projects/a%20b" {
		t.Errorf("Match = %+v %v", m, ok)
	}
	if m, ok := app.Match("/"); !ok || m.Route.ID != "index" || m.ParentPath != "" {
		t.Errorf("Match(/) = %+v %v", m, ok)
	}
	for _, p := range []string{"/nowhere", "/_not-found", "/%2e%2e/etc", "/projects?x=1", ""} {
		if m, ok := app.Match(p); ok {
			t.Errorf("Match(%q) = %+v", p, m)
		}
	}

	m.Params["id"] = "x"
	m.Meta["overlay"][0] = 'X'
	if again, _ := app.Match("/projects/a%20b/edit"); again.Params["id"] != "a b" || string(again.Meta["overlay"]) != "true" {
		t.Errorf("changing a match changed the App: %+v", again)
	}

	app.ResolveViews(overlayViews(app))
	if rec := serve(t, app, http.MethodGet, "/projects/a%20b/edit"); rec.Code != http.StatusOK {
		t.Fatalf("GET = %d", rec.Code)
	}
	wantViews := []gosolid.ViewRequest{{Name: "page", Path: "/projects/a%20b"}, {Name: "overlay", Path: "/projects/a%20b/edit"}}
	if !slices.Equal(rt.got.Views, wantViews) || len(rt.got.Routes) != 2 ||
		rt.got.Routes[0].ID != "project" || rt.got.Routes[0].Params["id"] != "a b" || rt.got.Routes[1].ID != "project-edit" {
		t.Errorf("render = %+v %+v", rt.got.Views, rt.got.Routes)
	}
	if rec := serve(t, app, http.MethodGet, "/projects/p1"); rec.Code != http.StatusOK || len(rt.got.Views) != 1 {
		t.Errorf("plain page = %d %+v", rec.Code, rt.got.Views)
	}
}
