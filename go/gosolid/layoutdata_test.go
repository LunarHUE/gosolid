package gosolid_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"testing"
	"testing/fstest"
	"time"

	"github.com/lunarhue/gosolid/go/gosolid"
)

func TestLayoutDataKey(t *testing.T) {
	if got := gosolid.LayoutDataKey(2, "orgs"); got != "$layout[2].orgs" {
		t.Errorf("LayoutDataKey = %q", got)
	}
}

func TestManifestLayoutDataAndSearchRefs(t *testing.T) {
	entry := func(data string) string {
		return `{"version":1,"routes":[{"id":"r","path":"/r","params":[],"module":"m","layouts":["a","b"],"meta":{},"data":` + data + `}]}`
	}
	for _, good := range []string{
		`{"$layout[0].orgs":{"capability":"org.list"},"$layout[1].orgs":{"capability":"org.list"},"orgs":{"capability":"org.list"}}`,
		`{"list":{"capability":"machine.list","input":{"page":{"$search":"page"},"q":{"$search":"q"}}}}`,
		`{"$layout[1].n":{"capability":"n","input":{"tab":{"$search":"tab"}}}}`,
	} {
		if _, err := gosolid.ParseRouteManifest([]byte(entry(good))); err != nil {
			t.Errorf("%s: %v", good, err)
		}
	}
	for _, bad := range []string{
		`{"$layout[2].orgs":{"capability":"org.list"}}`,
		`{"$layout[01].orgs":{"capability":"org.list"}}`,
		`{"$layout[-1].orgs":{"capability":"org.list"}}`,
		`{"$layout[0].":{"capability":"org.list"}}`,
		`{"$layout[0]orgs":{"capability":"org.list"}}`,
		`{"$orgs":{"capability":"org.list"}}`,
		`{"list":{"capability":"machine.list","input":{"page":{"$search":""}}}}`,
		`{"list":{"capability":"machine.list","input":{"page":{"$search":3}}}}`,
	} {
		if _, err := gosolid.ParseRouteManifest([]byte(entry(bad))); err == nil {
			t.Errorf("%s: want error", bad)
		}
	}
}

func TestMatchQueryBindsSearch(t *testing.T) {
	r := route("list", "/machines")
	r.Layouts = []string{"root"}
	r.Data = map[string]gosolid.DataDescriptor{
		"list":            {Capability: "machine.list", Input: json.RawMessage(`{"page":{"$search":"page"},"q":{"$search":"q"},"n":[{"$search":"page"}]}`)},
		"$layout[0].orgs": {Capability: "org.list"},
	}
	nf := route(gosolid.NotFoundRouteID, "/404")
	nf.Data = map[string]gosolid.DataDescriptor{"q": {Capability: "search", Input: json.RawMessage(`{"q":{"$search":"q"}}`)}}
	mx := mustMatcher(t, manifest(r, nf))

	m, ok, err := mx.MatchQuery("/machines", url.Values{"page": {"2", "3"}})
	if err != nil || !ok {
		t.Fatalf("MatchQuery = %v %v", ok, err)
	}
	if len(m.Data) != 2 || m.Data[0].Key != "$layout[0].orgs" || m.Data[1].Key != "list" {
		t.Fatalf("Data = %+v", m.Data)
	}
	if got := string(m.Data[1].Input); got != `{"n":["2"],"page":"2","q":""}` {
		t.Errorf("bound input = %s", got)
	}

	m, _, _ = mx.Match("/machines")
	if got := string(m.Data[1].Input); got != `{"n":[""],"page":"","q":""}` {
		t.Errorf("Match input = %s", got)
	}

	nfm, ok := mx.NotFoundQuery(url.Values{"q": {"lost"}})
	if !ok || string(nfm.Data[0].Input) != `{"q":"lost"}` {
		t.Errorf("NotFoundQuery = %v %+v", ok, nfm.Data)
	}
	if nfm, _ = mx.NotFound(); string(nfm.Data[0].Input) != `{"q":""}` {
		t.Errorf("NotFound = %+v", nfm.Data)
	}
}

const layoutRoutes = `{"version":1,"routes":[
  {"id":"members","path":"/orgs/{org}/members","params":["org"],"module":"m","layouts":["root","org"],"meta":{"auth":{"session":"required"}},
   "data":{"$layout[1].org":{"capability":"org.get","input":{"id":{"$param":"org"}}},
           "list":{"capability":"members.list","input":{"org":{"$param":"org"},"page":{"$search":"page"}}}}},
  {"id":"not-found","path":"/404","params":[],"module":"nf","layouts":[],"meta":{},
   "data":{"q":{"capability":"echo","input":{"v":{"$search":"q"}}}}}
]}`

type echoInput struct {
	V string `json:"v"`
}

type membersInput struct {
	Org  string `json:"org"`
	Page string `json:"page"`
}

type orgInput struct {
	ID string `json:"id"`
}

// newLayoutApp serves layoutRoutes. The org.get and members.list loaders
// each wait for the other to start, so a stream that runs them one after
// the other times out instead of finishing.
func newLayoutApp(t *testing.T, seen *string) *gosolid.App {
	t.Helper()
	var logs bytes.Buffer
	app := mustNew(t,
		gosolid.WithBuildID(""),
		gosolid.WithLimits(gosolid.Limits{DataTimeout: 2 * time.Second}),
		gosolid.WithDist(fstest.MapFS{"routes.json": {Data: []byte(layoutRoutes)}}),
		gosolid.WithLogger(gosolid.LoggerConfig{Handler: slog.NewTextHandler(&logs, nil)}),
	)
	var started sync.WaitGroup
	started.Add(2)
	both := make(chan struct{})
	go func() {
		started.Wait()
		close(both)
	}()
	wait := func(ctx context.Context) error {
		started.Done()
		select {
		case <-both:
			return nil
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	app.Handle("org.get", gosolid.NewLoader(func(ctx context.Context, in orgInput) (string, error) {
		return "org " + in.ID, wait(ctx)
	}))
	app.Handle("members.list", gosolid.NewLoader(func(ctx context.Context, in membersInput) (string, error) {
		return in.Org + " page " + in.Page, wait(ctx)
	}))
	app.Handle("echo", gosolid.NewLoader(func(_ context.Context, in echoInput) (string, error) { return in.V, nil }))
	app.Use("auth", gosolid.NewMiddleware(func(_ context.Context, r *http.Request, _ authRule) (struct{}, gosolid.NoClient, error) {
		*seen = r.URL.RequestURI()
		return struct{}{}, gosolid.NoClient{}, nil
	}))
	return app
}

func TestDataLayoutAndSearch(t *testing.T) {
	var seen string
	app := newLayoutApp(t, &seen)
	m, err := gosolid.ParseRouteManifest([]byte(layoutRoutes))
	if err != nil {
		t.Fatal(err)
	}

	rec := dataGet(t, app, "/orgs/o1/members?page=2&status=online", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d: %s", rec.Code, rec.Body.String())
	}
	got := dataByKey(checkStream(t, m, rec.Body.String()))
	if f := got["$layout[1].org"]; f.OK == nil || !*f.OK || string(f.Data) != `"org o1"` {
		t.Errorf("layout frame = %+v", f)
	}
	if f := got["list"]; f.OK == nil || !*f.OK || string(f.Data) != `"o1 page 2"` {
		t.Errorf("page frame = %+v", f)
	}
	if seen != "/orgs/o1/members?page=2&status=online" {
		t.Errorf("middleware saw %q", seen)
	}
}

func TestDataSkipLayouts(t *testing.T) {
	var seen string
	app := mustNew(t,
		gosolid.WithBuildID(""),
		gosolid.WithDist(fstest.MapFS{"routes.json": {Data: []byte(layoutRoutes)}}),
	)
	var orgCalls int
	app.Handle("org.get", gosolid.NewLoader(func(_ context.Context, in orgInput) (string, error) {
		orgCalls++
		return in.ID, nil
	}))
	app.Handle("members.list", gosolid.NewLoader(func(_ context.Context, in membersInput) (string, error) { return in.Page, nil }))
	app.Use("auth", gosolid.NewMiddleware(func(_ context.Context, r *http.Request, _ authRule) (struct{}, gosolid.NoClient, error) {
		seen = r.URL.RequestURI()
		return struct{}{}, gosolid.NoClient{}, nil
	}))

	rec := serve(t, app, http.MethodGet, "/_data?path="+url.QueryEscape("/orgs/o1/members?page=3")+"&skip=1")
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d: %s", rec.Code, rec.Body.String())
	}
	frames, err := gosolid.ParseDataStream(strings.NewReader(rec.Body.String()))
	if err != nil {
		t.Fatal(err)
	}
	got := dataByKey(frames)
	if _, ok := got["$layout[1].org"]; ok || orgCalls != 0 {
		t.Errorf("skipped layout ran: %+v, %d calls", got, orgCalls)
	}
	if f := got["list"]; string(f.Data) != `"3"` {
		t.Errorf("page frame = %+v", f)
	}
	if seen != "/orgs/o1/members?page=3" {
		t.Errorf("middleware saw %q", seen)
	}

	// A level the route doesn't have skips nothing.
	rec = serve(t, app, http.MethodGet, "/_data?path=/orgs/o1/members&skip=0,7")
	if frames, err = gosolid.ParseDataStream(strings.NewReader(rec.Body.String())); err != nil || len(dataByKey(frames)) != 2 {
		t.Errorf("skip=0,7 = %v %s", err, rec.Body.String())
	}

	for _, target := range []string{
		"/_data?path=/orgs/o1/members&skip=x",
		"/_data?path=/orgs/o1/members&skip=-1",
		"/_data?path=/orgs/o1/members&skip=01",
		"/_data?path=/orgs/o1/members&skip=1,",
		"/_data?path=/orgs/o1/members&skip=0&skip=1",
		"/_data?path=" + url.QueryEscape("/orgs/o1/members?a#b"),
		"/_data?path=" + url.QueryEscape("/orgs/o1/members?a=\n"),
		"/_data?path=" + url.QueryEscape("/orgs/o1/members?a=%zz"),
		"/_data?path=" + url.QueryEscape("/orgs/../members?page=1"),
		"/_data?path=" + url.QueryEscape("/orgs/o1/members?"+strings.Repeat("a=1&", 200)),
	} {
		if rec := serve(t, app, http.MethodGet, target); rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "bad_path") {
			t.Errorf("%s = %d %s", target, rec.Code, rec.Body.String())
		}
	}
}

func TestDataNotFoundSearch(t *testing.T) {
	var seen string
	app := newLayoutApp(t, &seen)
	rec := dataGet(t, app, "/nowhere?q=lost", nil)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("status %d", rec.Code)
	}
	frames, err := gosolid.ParseDataStream(strings.NewReader(rec.Body.String()))
	if err != nil {
		t.Fatal(err)
	}
	if f := dataByKey(frames)["q"]; string(f.Data) != `"lost"` {
		t.Errorf("not-found frame = %+v", f)
	}
}

func TestRenderAllowsLayoutCapabilities(t *testing.T) {
	rt := &scriptRuntime{calls: []string{"$layout[1].org", "list", "q"}}
	app := mustNew(t, gosolid.WithDist(fstest.MapFS{"routes.json": {Data: []byte(layoutRoutes)}}), gosolid.WithRuntime(rt), gosolid.WithBuildID("b7"))
	// Go binds every input: the org param, and on SSR too the page query.
	app.Handle("org.get", gosolid.NewLoader(func(_ context.Context, in orgInput) (string, error) { return "org " + in.ID, nil }))
	app.Handle("members.list", gosolid.NewLoader(func(_ context.Context, in membersInput) (string, error) { return in.Org + " page " + in.Page, nil }))
	app.Handle("echo", gosolid.NewLoader(func(_ context.Context, in echoInput) (string, error) { return "echo " + in.V, nil }))
	app.Use("auth", gosolid.NewMiddleware(func(context.Context, *http.Request, authRule) (struct{}, gosolid.NoClient, error) {
		return struct{}{}, gosolid.NoClient{}, nil
	}))
	rec := serve(t, app, http.MethodGet, "/orgs/o1/members?page=2")
	if want := `$layout[1].org="org o1";list="o1 page 2";q=undeclared;`; rec.Code != http.StatusOK || rec.Body.String() != want {
		t.Errorf("render = %d %q, want %q", rec.Code, rec.Body.String(), want)
	}
	if rt.got.URL != "/orgs/o1/members?page=2" {
		t.Errorf("RenderRequest.URL = %q", rt.got.URL)
	}
}

// SSR binds {"$search": name} the way /_data does: the view on the
// request's own path reads the request's query, the not-found route
// included, and any other view, such as a peek, reads "".
func TestRenderSearch(t *testing.T) {
	rt := &scriptRuntime{calls: []string{"q"}}
	app := mustNew(t, gosolid.WithDist(fstest.MapFS{"routes.json": {Data: []byte(layoutRoutes)}}), gosolid.WithRuntime(rt))
	app.Handle("echo", gosolid.NewLoader(func(_ context.Context, in echoInput) (string, error) { return "echo " + in.V, nil }))
	app.Handle("members.list", gosolid.NewLoader(func(_ context.Context, in membersInput) (string, error) { return in.Org + " page " + in.Page, nil }))
	app.Use("auth", gosolid.NewMiddleware(func(context.Context, *http.Request, authRule) (struct{}, gosolid.NoClient, error) {
		return struct{}{}, gosolid.NoClient{}, nil
	}))
	rec := serve(t, app, http.MethodGet, "/nowhere?q=lost")
	if want := `q="echo lost";`; rec.Code != http.StatusNotFound || rec.Body.String() != want {
		t.Errorf("not-found = %d %q, want %q", rec.Code, rec.Body.String(), want)
	}

	app.ResolveViews(func(r *http.Request) []gosolid.ViewRequest {
		return []gosolid.ViewRequest{{Name: "page", Path: r.URL.EscapedPath()}, {Name: "peek", Path: r.URL.Query().Get("p")}}
	})
	rt.calls = []string{"list", "1/list"}
	rec = serve(t, app, http.MethodGet, "/orgs/o1/members?page=3&p="+url.QueryEscape("/orgs/o2/members"))
	if want := `list="o1 page 3";1/list="o2 page ";`; rec.Code != http.StatusOK || rec.Body.String() != want {
		t.Errorf("peek = %d %q, want %q", rec.Code, rec.Body.String(), want)
	}
}

// A cold load and the /_data request revalidate() sends for the same URL bind
// the same input. Each value is what URLSearchParams gives for the first "page".
func TestSearchSemicolon(t *testing.T) {
	rt := &scriptRuntime{calls: []string{"list", "1/list"}}
	app := mustNew(t,
		gosolid.WithDist(fstest.MapFS{"routes.json": {Data: []byte(layoutRoutes)}}),
		gosolid.WithRuntime(rt),
		gosolid.WithRewrite("/promo", "/orgs/o1/members?ref=promo"),
	)
	app.Handle("org.get", gosolid.NewLoader(func(_ context.Context, in orgInput) (string, error) { return in.ID, nil }))
	app.Handle("members.list", gosolid.NewLoader(func(_ context.Context, in membersInput) (string, error) { return in.Page, nil }))
	app.Use("auth", gosolid.NewMiddleware(func(context.Context, *http.Request, authRule) (struct{}, gosolid.NoClient, error) {
		return struct{}{}, gosolid.NoClient{}, nil
	}))
	// The second view shows the same query through ViewRequest.Search.
	app.ResolveViews(func(r *http.Request) []gosolid.ViewRequest {
		return []gosolid.ViewRequest{
			{Name: "page", Path: r.URL.EscapedPath()},
			{Name: "peek", Path: "/orgs/o2/members", Search: &r.URL.RawQuery},
		}
	})

	const path = "/orgs/o1/members"
	for _, tt := range []struct{ query, value string }{
		{"page=plain", "plain"},
		{"page=a;b", "a;b"},
		{"page=a%3Bb", "a;b"},
		{"page=a;b&page=second", "a;b"},
		{"page=ok&x=a;b", "ok"},
		{"x=1;page=2", ""},
		{";page=1&page=2", "2"},
		{"page=a+b;c%3Dd;", "a b;c=d;"},
	} {
		want := fmt.Sprintf("list=%q;1/list=%q;", tt.value, tt.value)
		for _, page := range []string{path, "/promo"} {
			rec := serve(t, app, http.MethodGet, page+"?"+tt.query)
			if rec.Code != http.StatusOK || rec.Body.String() != want {
				t.Errorf("render %s?%s = %d %q, want %q", page, tt.query, rec.Code, rec.Body.String(), want)
			}
		}
		// The router sends the parsed value, encoded again. A hand-written
		// request may send the query as it is.
		for _, query := range []string{url.Values{"page": {tt.value}}.Encode(), tt.query} {
			rec := dataGet(t, app, path+"?"+query, nil)
			frames, err := gosolid.ParseDataStream(strings.NewReader(rec.Body.String()))
			if err != nil {
				t.Errorf("/_data %s = %d %v", query, rec.Code, err)
				continue
			}
			var got string
			if f := dataByKey(frames)["list"]; json.Unmarshal(f.Data, &got) != nil || got != tt.value {
				t.Errorf("/_data %s = %+v, want %q", query, f, tt.value)
			}
		}
	}

	// A bad percent escape still drops its pair on a cold load, and /_data
	// still refuses it.
	for _, query := range []string{"page=100%", "page=a;b%zz", "page=%;41"} {
		if rec := serve(t, app, http.MethodGet, path+"?"+query); rec.Code != http.StatusOK || rec.Body.String() != `list="";1/list="";` {
			t.Errorf("render ?%s = %d %q", query, rec.Code, rec.Body.String())
		}
		if rec := dataGet(t, app, path+"?"+query, nil); rec.Code != http.StatusBadRequest {
			t.Errorf("/_data ?%s = %d, want 400", query, rec.Code)
		}
	}
}

func TestIndependentViewSearch(t *testing.T) {
	var routes gosolid.RouteManifest
	if err := json.Unmarshal([]byte(layoutRoutes), &routes); err != nil {
		t.Fatal(err)
	}
	mx := mustMatcher(t, routes)
	own, empty := "?page=2&page=9", ""
	const path = "/orgs/o1/members"
	views := []gosolid.ViewRequest{
		{Name: "page", Path: path},
		{Name: "same", Path: path, Search: &own},
		{Name: "other", Path: "/orgs/o2/members", Search: new("page=3")},
		{Name: "empty", Path: path, Search: &empty},
		{Name: "missing", Path: "/missing", Search: new("q=lost")},
	}
	got, err := gosolid.MatchViews(mx, views, path, url.Values{"page": {"1"}})
	if err != nil {
		t.Fatal(err)
	}
	for i, want := range []string{"1", "2", "3", "", "lost"} {
		key, field := 1, "page"
		if i == 4 {
			key, field = 0, "v"
		}
		var input map[string]string
		if err := json.Unmarshal(got[i].Match.Data[key].Input, &input); err != nil || input[field] != want {
			t.Errorf("%s input = %v, want %s=%q, err=%v", views[i].Name, input, field, want, err)
		}
	}
}
