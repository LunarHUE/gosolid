package gosolid_test

import (
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/lunarhue/gosolid/go/gosolid"
)

func route(id, path string, params ...string) gosolid.RouteEntry {
	if params == nil {
		params = []string{}
	}
	return gosolid.RouteEntry{
		ID: id, Path: path, Params: params, Module: "src/routes/" + id + ".tsx",
		Layouts: []string{}, Meta: map[string]json.RawMessage{}, Data: map[string]gosolid.DataDescriptor{},
	}
}

func manifest(routes ...gosolid.RouteEntry) gosolid.RouteManifest {
	return gosolid.RouteManifest{Version: gosolid.ManifestVersion, Routes: routes}
}

func mustMatcher(t *testing.T, m gosolid.RouteManifest, opts ...gosolid.MatcherOption) *gosolid.Matcher {
	t.Helper()
	mx, err := gosolid.NewMatcher(m, opts...)
	if err != nil {
		t.Fatalf("NewMatcher: %v", err)
	}
	return mx
}

func routerTable() gosolid.RouteManifest {
	return manifest(
		route("index", "/"),
		route("machines", "/machines"),
		route("machines-new", "/machines/new"),
		route("machine", "/machines/{id}", "id"),
		route("machine-log", "/machines/{id}/logs/{line}", "id", "line"),
		route("docs", "/docs/{path...}", "path"),
		route("settings", "/settings/"),
	)
}

func TestMatcherMatch(t *testing.T) {
	mx := mustMatcher(t, routerTable())
	tests := []struct {
		path   string
		id     string // "" means no match
		params map[string]string
	}{
		{"/", "index", map[string]string{}},
		{"/machines", "machines", map[string]string{}},
		{"/machines/new", "machines-new", map[string]string{}}, // static beats {id}
		{"/machines/m1", "machine", map[string]string{"id": "m1"}},
		{"/machines/m%201", "machine", map[string]string{"id": "m 1"}},
		{"/machines/a%2Fb", "machine", map[string]string{"id": "a/b"}},
		{"/machines/100%25", "machine", map[string]string{"id": "100%"}},
		{"/machines/m1/logs/7", "machine-log", map[string]string{"id": "m1", "line": "7"}},
		{"/docs/", "docs", map[string]string{"path": ""}},
		{"/docs/a/b/c.md", "docs", map[string]string{"path": "a/b/c.md"}},
		{"/settings/", "settings", map[string]string{}},
		{"/machines/./m1", "machine", map[string]string{"id": "m1"}}, // ValidatePath cleans "."
		{"/machines//m1", "machine", map[string]string{"id": "m1"}},  // and repeated slashes

		// A trailing slash is dropped, except where only the slash matches.
		{"/machines/", "machines", map[string]string{}},
		{"/machines/new/", "machines-new", map[string]string{}},
		{"/machines/m1/", "machine", map[string]string{"id": "m1"}},
		{"/machines/m1//", "machine", map[string]string{"id": "m1"}},
		{"/machines/a%2F/", "machine", map[string]string{"id": "a/"}},
		{"/docs/a/b/", "docs", map[string]string{"path": "a/b"}},

		// No catch-all from "/", and a slash is never added.
		{"/unknown", "", nil},
		{"/unknown/", "", nil},
		{"/settings", "", nil},
		{"/docs", "", nil},
		{"/machines/m1/logs", "", nil},
	}
	for _, tt := range tests {
		rm, ok, err := mx.Match(tt.path)
		if err != nil {
			t.Errorf("Match(%q): %v", tt.path, err)
			continue
		}
		if tt.id == "" {
			if ok {
				t.Errorf("Match(%q) = %q, want no match", tt.path, rm.Route.ID)
			}
			continue
		}
		if !ok || rm.Route.ID != tt.id || !maps.Equal(rm.Params, tt.params) {
			t.Errorf("Match(%q) = %q %v %v, want %q %v", tt.path, rm.Route.ID, rm.Params, ok, tt.id, tt.params)
		}
		if rm.Params == nil || rm.Meta == nil {
			t.Errorf("Match(%q): nil Params or Meta", tt.path)
		}
	}
}

func optionalSplat(id, path, param string) gosolid.RouteEntry {
	r := route(id, path, param)
	r.OptionalSplat = true
	r.Data = map[string]gosolid.DataDescriptor{
		"page": {Capability: "docs.page", Input: json.RawMessage(`{"slug":{"$param":"` + param + `"}}`)},
	}
	return r
}

func TestMatcherOptionalSplat(t *testing.T) {
	mx := mustMatcher(t, manifest(
		optionalSplat("docs", "/docs/{slug...}", "slug"),
		route("docs-new", "/docs/new"),
		route("blog-post", "/blog/{id}", "id"),
		optionalSplat("rest", "/{rest...}", "rest"),
		route("about", "/about"),
	))
	tests := []struct {
		path   string
		id     string
		params map[string]string
	}{
		{"/docs", "docs", map[string]string{"slug": ""}},
		{"/docs/", "docs", map[string]string{"slug": ""}},
		{"/docs/getting-started/install", "docs", map[string]string{"slug": "getting-started/install"}},
		{"/docs/a%20b/c", "docs", map[string]string{"slug": "a b/c"}},
		{"/docs/new", "docs-new", map[string]string{}},
		{"/", "rest", map[string]string{"rest": ""}},
		{"/a/b", "rest", map[string]string{"rest": "a/b"}},
		{"/about", "about", map[string]string{}},
		{"/about/", "about", map[string]string{}}, // not the catch-all with "about/"
		{"/blog", "rest", map[string]string{"rest": "blog"}},
		{"/blog/7", "blog-post", map[string]string{"id": "7"}},
	}
	for _, tt := range tests {
		rm, ok, err := mx.Match(tt.path)
		if err != nil || !ok || rm.Route.ID != tt.id || !maps.Equal(rm.Params, tt.params) {
			t.Errorf("Match(%q) = %q %v %v %v, want %q %v", tt.path, rm.Route.ID, rm.Params, ok, err, tt.id, tt.params)
			continue
		}
		if tt.id != "docs" {
			continue
		}
		in, _ := json.Marshal(map[string]string{"slug": tt.params["slug"]})
		if len(rm.Data) != 1 || string(rm.Data[0].Input) != string(in) {
			t.Errorf("Match(%q) data = %+v, want input %s", tt.path, rm.Data, in)
		}
	}
}

func TestMatcherRejectsUnsafePaths(t *testing.T) {
	mx := mustMatcher(t, routerTable())
	for _, p := range []string{
		"",
		"machines/m1",
		"//evil.com/x",
		"/machines/../secret",
		"/machines/%2e%2e/secret",
		"/machines/%2E%2E%2Fsecret",
		"/machines/m1\x00",
		"/machines/m1%00",
		"/machines/m1%0d%0aSet-Cookie:x",
		"/machines\\m1",
		"/machines/%5cm1",
		"/machines/100%", // r.URL.Path of "/machines/100%25": never pass the unescaped path
		"/machines/%zz",
		"/machines/m1?x=1",
		"/machines/m1#frag",
	} {
		if _, ok, err := mx.Match(p); !errors.Is(err, gosolid.ErrBadPath) || ok {
			t.Errorf("Match(%q) = %v, %v; want ErrBadPath", p, ok, err)
		}
	}
}

func TestMatcherNil(t *testing.T) {
	var mx *gosolid.Matcher
	if _, ok, err := mx.Match("/x"); ok || err != nil {
		t.Errorf("nil Match = %v %v", ok, err)
	}
	if _, ok, err := mx.Match("//x"); ok || !errors.Is(err, gosolid.ErrBadPath) {
		t.Errorf("nil Match bad path = %v %v", ok, err)
	}
	if _, ok := mx.NotFound(); ok {
		t.Error("nil NotFound found a route")
	}
}

func TestNewMatcherRejectsConflicts(t *testing.T) {
	tests := []struct {
		name   string
		routes []gosolid.RouteEntry
	}{
		{"same path", []gosolid.RouteEntry{route("a", "/x"), route("b", "/x")}},
		{"same shape", []gosolid.RouteEntry{route("a", "/m/{id}", "id"), route("b", "/m/{slug}", "slug")}},
		{"ambiguous", []gosolid.RouteEntry{route("a", "/{a}/x", "a"), route("b", "/x/{b}", "b")}},
		{"splat twice", []gosolid.RouteEntry{route("a", "/d/{p...}", "p"), route("b", "/d/{q...}", "q")}},
		{"trailing slash twice", []gosolid.RouteEntry{route("a", "/s/"), route("b", "/s/{$}")}},
		{"bad wildcard", []gosolid.RouteEntry{route("a", "/m/{id", "id")}},
		{"splat not last", []gosolid.RouteEntry{route("a", "/d/{p...}/x", "p")}},
		{"page on an optional base", []gosolid.RouteEntry{route("a", "/d"), optionalSplat("b", "/d/{p...}", "p")}},
		{"index on an optional base", []gosolid.RouteEntry{route("a", "/"), optionalSplat("b", "/{p...}", "p")}},
		{"splat beside optional", []gosolid.RouteEntry{route("a", "/d/{p...}", "p"), optionalSplat("b", "/d/{q...}", "q")}},
		{"optional without splat", []gosolid.RouteEntry{optionalSplat("a", "/d/{p}", "p")}},
	}
	for _, tt := range tests {
		if _, err := gosolid.NewMatcher(manifest(tt.routes...)); err == nil {
			t.Errorf("%s: NewMatcher accepted %v", tt.name, tt.routes)
		}
	}

	// These look alike but net/http orders them, so they're fine.
	ok := manifest(
		route("index", "/"),
		route("all", "/{path...}", "path"),
		route("m", "/m/{id}", "id"),
		route("m-new", "/m/new"),
	)
	mx := mustMatcher(t, ok)
	for p, want := range map[string]string{"/": "index", "/zzz/y": "all", "/m/new": "m-new", "/m/1": "m"} {
		if rm, _, _ := mx.Match(p); rm.Route.ID != want {
			t.Errorf("Match(%q) = %q, want %q", p, rm.Route.ID, want)
		}
	}
}

func TestNewMatcherValidates(t *testing.T) {
	bad := manifest(route("a", "/x"))
	bad.Version = 2
	if _, err := gosolid.NewMatcher(bad); err == nil {
		t.Error("version 2 accepted")
	}
	if _, err := gosolid.NewMatcher(manifest(route("a", "/x")), gosolid.LayoutMeta("l.tsx", map[string]json.RawMessage{"Bad Key": nil})); err == nil {
		t.Error("invalid layout meta key accepted")
	}
}

func TestMetaMerge(t *testing.T) {
	page := route("detail", "/m/{id}", "id")
	page.Layouts = []string{"root.tsx", "authed.tsx"}
	page.Meta = map[string]json.RawMessage{
		"rbac": json.RawMessage(`{"role":"admin"}`),
		"auth": json.RawMessage(`{"session":"optional"}`),
	}
	other := route("other", "/o")
	other.Layouts = []string{"root.tsx"}
	bare := route("bare", "/b")

	mx := mustMatcher(t, manifest(page, other, bare),
		gosolid.LayoutMeta("root.tsx", map[string]json.RawMessage{
			"tenant": json.RawMessage(`{"from":"host"}`),
			"auth":   json.RawMessage(`{"session":"none"}`),
		}),
		gosolid.LayoutMeta("authed.tsx", map[string]json.RawMessage{
			"auth":  json.RawMessage(`{"session":"required"}`),
			"audit": json.RawMessage(`true`),
		}),
	)

	rm, _, err := mx.Match("/m/1")
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]string{
		"tenant": `{"from":"host"}`,
		"auth":   `{"session":"optional"}`, // page beats authed.tsx beats root.tsx
		"audit":  `true`,
		"rbac":   `{"role":"admin"}`,
	}
	if len(rm.Meta) != len(want) {
		t.Errorf("Meta = %s", metaString(rm.Meta))
	}
	for k, v := range want {
		if string(rm.Meta[k]) != v {
			t.Errorf("Meta[%q] = %s, want %s", k, rm.Meta[k], v)
		}
	}
	// Outer levels first, alphabetical within a level; auth keeps the
	// position root.tsx gave it.
	if wantOrder := []string{"auth", "tenant", "audit", "rbac"}; !slices.Equal(rm.MetaOrder, wantOrder) {
		t.Errorf("MetaOrder = %v, want %v", rm.MetaOrder, wantOrder)
	}

	rm, _, _ = mx.Match("/o")
	if string(rm.Meta["auth"]) != `{"session":"none"}` || len(rm.Meta) != 2 {
		t.Errorf("root-only Meta = %s", metaString(rm.Meta))
	}
	rm, _, _ = mx.Match("/b")
	if len(rm.Meta) != 0 || len(rm.MetaOrder) != 0 {
		t.Errorf("bare Meta = %s %v", metaString(rm.Meta), rm.MetaOrder)
	}

	// Callers get their own copy.
	rm, _, _ = mx.Match("/m/1")
	delete(rm.Meta, "auth")
	if rm, _, _ = mx.Match("/m/1"); rm.Meta["auth"] == nil {
		t.Error("mutating a match changed the matcher")
	}
}

func metaString(m map[string]json.RawMessage) string {
	var b strings.Builder
	for _, k := range slices.Sorted(maps.Keys(m)) {
		fmt.Fprintf(&b, "%s=%s ", k, m[k])
	}
	return b.String()
}

func TestDataParamBinding(t *testing.T) {
	r := route("log", "/m/{id}/logs/{line}", "id", "line")
	r.Data = map[string]gosolid.DataDescriptor{
		"summary": {Capability: "machine.get", Input: json.RawMessage(`{"id":{"$param":"id"}}`)},
		"line": {Capability: "log.line", Input: json.RawMessage(
			`{"where":{"machine":{"$param":"id"},"at":[{"$param":"line"},1.50,"x"]},"big":12345678901234567890,"lit":{"$param":"id","x":1},"n":null}`)},
		"fleet": {Capability: "fleet.summary"},
	}
	mx := mustMatcher(t, manifest(r))
	rm, ok, err := mx.Match("/m/m%201/logs/9")
	if err != nil || !ok {
		t.Fatalf("Match = %v %v", ok, err)
	}
	if len(rm.Data) != 3 {
		t.Fatalf("Data = %+v", rm.Data)
	}
	// Sorted by key.
	if rm.Data[0].Key != "fleet" || rm.Data[1].Key != "line" || rm.Data[2].Key != "summary" {
		t.Errorf("order = %s %s %s", rm.Data[0].Key, rm.Data[1].Key, rm.Data[2].Key)
	}
	if rm.Data[0].Input != nil || rm.Data[0].Capability != "fleet.summary" {
		t.Errorf("no-input descriptor = %+v", rm.Data[0])
	}
	// A two-key object with $param is a literal; numbers keep their text.
	wantLine := `{"big":12345678901234567890,"lit":{"$param":"id","x":1},"n":null,"where":{"at":["9",1.50,"x"],"machine":"m 1"}}`
	if got := string(rm.Data[1].Input); got != wantLine {
		t.Errorf("line input = %s\nwant %s", got, wantLine)
	}
	if got := string(rm.Data[2].Input); got != `{"id":"m 1"}` || rm.Data[2].Capability != "machine.get" {
		t.Errorf("summary = %s %s", rm.Data[2].Capability, got)
	}
}

func TestDataParamValueIsData(t *testing.T) {
	r := route("m", "/m/{id}", "id")
	r.Data = map[string]gosolid.DataDescriptor{"x": {Capability: "c", Input: json.RawMessage(`{"id":{"$param":"id"}}`)}}
	mx := mustMatcher(t, manifest(r))
	rm, _, err := mx.Match(`/m/%22%7D%2C%22admin%22%3Atrue%2C%22a%22%3A%7B%22`)
	if err != nil {
		t.Fatal(err)
	}
	var in map[string]any
	if err := json.Unmarshal(rm.Data[0].Input, &in); err != nil || len(in) != 1 || in["id"] != `"},"admin":true,"a":{"` {
		t.Errorf("injected input = %s (%v)", rm.Data[0].Input, err)
	}
}

func TestDataMissingParam(t *testing.T) {
	// Validate refuses a reference to a param the path lacks...
	r := route("m", "/m/{id}", "id")
	r.Data = map[string]gosolid.DataDescriptor{"x": {Capability: "c", Input: json.RawMessage(`{"a":[{"$param":"nope"}]}`)}}
	if _, err := gosolid.NewMatcher(manifest(r)); err == nil || !strings.Contains(err.Error(), "nope") {
		t.Errorf("unknown param ref: %v", err)
	}

	// ...and the not-found route has no params at all, so any reference
	// there fails when the matcher is built.
	nf := route(gosolid.NotFoundRouteID, "/{path...}", "path")
	nf.Data = map[string]gosolid.DataDescriptor{"x": {Capability: "c", Input: json.RawMessage(`{"p":{"$param":"path"}}`)}}
	if _, err := gosolid.NewMatcher(manifest(nf)); !errors.Is(err, gosolid.ErrMissingParam) {
		t.Errorf("not-found param ref: %v", err)
	}
}

func TestNotFound(t *testing.T) {
	if _, ok := mustMatcher(t, routerTable()).NotFound(); ok {
		t.Error("NotFound without a not-found route")
	}

	nf := route(gosolid.NotFoundRouteID, "/_not-found")
	nf.Layouts = []string{"root.tsx"}
	nf.Data = map[string]gosolid.DataDescriptor{"nav": {Capability: "nav.links", Input: json.RawMessage(`{"limit":5}`)}}
	mx := mustMatcher(t, manifest(route("index", "/"), nf),
		gosolid.LayoutMeta("root.tsx", map[string]json.RawMessage{"tenant": json.RawMessage(`{}`)}))

	// The not-found route is never matched by its path.
	for _, p := range []string{"/nope", "/_not-found"} {
		if rm, ok, err := mx.Match(p); ok || err != nil {
			t.Errorf("Match(%q) = %q %v %v", p, rm.Route.ID, ok, err)
		}
	}
	rm, ok := mx.NotFound()
	if !ok || rm.Route.ID != gosolid.NotFoundRouteID || len(rm.Params) != 0 || rm.Params == nil {
		t.Fatalf("NotFound = %+v %v", rm, ok)
	}
	if rm.Meta["tenant"] == nil || len(rm.Data) != 1 || string(rm.Data[0].Input) != `{"limit":5}` {
		t.Errorf("NotFound meta/data = %s %+v", metaString(rm.Meta), rm.Data)
	}
	rm.Params["x"] = "y"
	rm.Meta["y"] = nil
	if again, _ := mx.NotFound(); len(again.Params) != 0 || len(again.Meta) != 1 {
		t.Error("mutating NotFound changed the matcher")
	}
}

func TestMatchViews(t *testing.T) {
	mx := mustMatcher(t, routerTable())
	got, err := gosolid.MatchViews(mx, []gosolid.ViewRequest{
		{Name: "page", Path: "/machines/m1"},
		{Name: "peek", Path: "/docs/intro"},
		{Name: "drawer", Path: "/nowhere"},
	}, "/machines/m1", nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 3 ||
		!got[0].Matched || got[0].Match.Route.ID != "machine" || got[0].Match.Params["id"] != "m1" ||
		!got[1].Matched || got[1].Match.Route.ID != "docs" || got[1].View.Name != "peek" ||
		got[2].Matched || got[2].View.Path != "/nowhere" {
		t.Errorf("MatchViews = %+v", got)
	}

	opt := mustMatcher(t, manifest(optionalSplat("docs", "/docs/{slug...}", "slug")))
	got, err = gosolid.MatchViews(opt, []gosolid.ViewRequest{
		{Name: "page", Path: "/docs"},
		{Name: "peek", Path: "/docs/a/b"},
	}, "/docs", nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 ||
		!got[0].Matched || got[0].Match.Route.ID != "docs" || !maps.Equal(got[0].Match.Params, map[string]string{"slug": ""}) ||
		!got[1].Matched || got[1].Match.Route.ID != "docs" || got[1].Match.Params["slug"] != "a/b" {
		t.Errorf("MatchViews optional = %+v", got)
	}

	_, err = gosolid.MatchViews(mx, []gosolid.ViewRequest{{Name: "page", Path: "/"}, {Name: "peek", Path: "/%2e%2e/etc"}}, "/", nil)
	if !errors.Is(err, gosolid.ErrBadPath) || !strings.Contains(err.Error(), `"peek"`) {
		t.Errorf("bad peek path: %v", err)
	}

	if got, err := gosolid.MatchViews(nil, []gosolid.ViewRequest{{Name: "page", Path: "/"}}, "/", nil); err != nil || got[0].Matched {
		t.Errorf("nil matcher = %+v %v", got, err)
	}
}

func TestViewsLimit(t *testing.T) {
	many := make([]gosolid.ViewRequest, 100)
	for i := range many {
		many[i] = gosolid.ViewRequest{Name: fmt.Sprintf("v%d", i), Path: "/"}
	}
	if err := gosolid.ValidateViews(many, gosolid.DefaultLimits()); !errors.Is(err, gosolid.ErrTooManyViews) {
		t.Errorf("100 views: %v", err)
	}

	rt := &countingRuntime{}
	app := mustNew(t, gosolid.WithRuntime(rt))
	app.ResolveViews(func(*http.Request) []gosolid.ViewRequest { return many })
	if rec := serve(t, app, http.MethodGet, "/"); rec.Code != http.StatusBadRequest {
		t.Errorf("100 views = %d", rec.Code)
	}
	if rt.got.URL != "" {
		t.Error("runtime ran with 100 views")
	}
}

func TestDefaultViewKeepsEscaping(t *testing.T) {
	// The default view must carry the escaped path so a literal %25 is not
	// unescaped twice on its way to the matcher.
	rt := &fakeRuntime{}
	app := mustNew(t, gosolid.WithRuntime(rt))
	if rec := serve(t, app, http.MethodGet, "/machines/100%25"); rec.Code != http.StatusOK {
		t.Fatalf("status = %d", rec.Code)
	}
	if len(rt.got.Views) != 1 || rt.got.Views[0].Path != "/machines/100%25" {
		t.Fatalf("views = %+v", rt.got.Views)
	}
	rm, ok, err := mustMatcher(t, routerTable()).Match(rt.got.Views[0].Path)
	if err != nil || !ok || rm.Params["id"] != "100%" {
		t.Errorf("Match = %v %v %v", rm.Params, ok, err)
	}
}

func TestNewLoadsRoutesFromWebFS(t *testing.T) {
	b, err := os.ReadFile(filepath.Join("testdata", "routes.json"))
	if err != nil {
		t.Fatal(err)
	}
	if mustNew(t, gosolid.WithDist(fstest.MapFS{"routes.json": {Data: b}})) == nil {
		t.Fatal("New returned nil")
	}
	// No routes.json is fine: the app just has no routes.
	if mustNew(t, gosolid.WithDist(fstest.MapFS{"client/x.js": {Data: []byte("x")}})) == nil {
		t.Fatal("New returned nil")
	}

	for name, data := range map[string]string{
		"bad json":      `{`,
		"bad version":   `{"version":9,"routes":[]}`,
		"conflict":      `{"version":1,"routes":[{"id":"a","path":"/x","params":[],"module":"a","layouts":[],"meta":{},"data":{}},{"id":"b","path":"/x","params":[],"module":"b","layouts":[],"meta":{},"data":{}}]}`,
		"unknown field": `{"version":1,"routes":[],"extra":1}`,
	} {
		if _, err := gosolid.New(gosolid.WithDist(fstest.MapFS{"routes.json": {Data: []byte(data)}})); err == nil {
			t.Errorf("%s: New returned no error", name)
		}
	}
}
