package gosolid_test

import (
	"encoding/json"
	"slices"
	"testing"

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
