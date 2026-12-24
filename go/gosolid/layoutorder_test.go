package gosolid_test

import (
	"context"
	"encoding/json"
	"net/http"
	"reflect"
	"slices"
	"testing"
	"testing/fstest"

	"github.com/lunarhue/gosolid/go/gosolid"
)

// Each layout's middleware sorts before the one of the layout around it.
// "stop" is the same chain with a rule that ends it at the third level.
const orderRoutes = `{"version":1,"routes":[
  {"id":"nested","path":"/nested","params":[],"module":"p","layouts":["l1","l2","l3"],
   "meta":{"zeta":"","mid":"","beta":"","alpha":""},"data":{}},
  {"id":"stop","path":"/stop","params":[],"module":"p","layouts":["l1","l2","l3"],
   "meta":{"zeta":"","mid":"","beta":"stop","alpha":""},"data":{}},
  {"id":"flat","path":"/flat","params":[],"module":"p","layouts":[],
   "meta":{"zeta":"","mid":"","beta":"","alpha":""},"data":{}}
]}`

type orderApp struct {
	app *gosolid.App
	ran []string
	// sawZeta is whether beta could read zeta's server value.
	sawZeta bool
}

func newOrderApp(t *testing.T, opts ...gosolid.Option) *orderApp {
	t.Helper()
	o := &orderApp{app: mustNew(t, append(opts, gosolid.WithRuntime(&fakeRuntime{}))...)}
	var zeta *gosolid.Middleware[string, string, gosolid.NoClient]
	mw := func(name string) *gosolid.Middleware[string, string, gosolid.NoClient] {
		return gosolid.NewMiddleware(func(ctx context.Context, _ *http.Request, rule string) (string, gosolid.NoClient, error) {
			o.ran = append(o.ran, name)
			if name == "beta" {
				_, o.sawZeta = zeta.FromContext(ctx)
			}
			h := gosolid.ResponseHeader(ctx)
			h.Set("Cache-Control", name)
			h.Add("Set-Cookie", name+"=1")
			if rule == "stop" {
				return "", gosolid.NoClient{}, gosolid.Status(http.StatusForbidden)
			}
			return name, gosolid.NoClient{}, nil
		})
	}
	zeta = mw("zeta")
	o.app.Use("zeta", zeta)
	for _, name := range []string{"mid", "beta", "alpha"} {
		o.app.Use(name, mw(name))
	}
	return o
}

func (o *orderApp) check(t *testing.T) {
	t.Helper()
	tests := []struct {
		path string
		code int
		want []string
	}{
		{"/nested", http.StatusOK, []string{"zeta", "mid", "beta", "alpha"}},
		{"/stop", http.StatusForbidden, []string{"zeta", "mid", "beta"}},
		{"/flat", http.StatusOK, []string{"alpha", "beta", "mid", "zeta"}},
	}
	for _, tc := range tests {
		o.ran, o.sawZeta = nil, false
		rec := serve(t, o.app, http.MethodGet, tc.path)
		if rec.Code != tc.code {
			t.Errorf("%s: status %d, want %d", tc.path, rec.Code, tc.code)
		}
		if !slices.Equal(o.ran, tc.want) {
			t.Errorf("%s: ran %v, want %v", tc.path, o.ran, tc.want)
		}
		if tc.path != "/flat" && !o.sawZeta {
			t.Errorf("%s: beta can't read the outer middleware's value", tc.path)
		}
		cookies := make([]string, 0, len(tc.want))
		for _, name := range tc.want {
			cookies = append(cookies, name+"=1")
		}
		if got := rec.Header().Values("Set-Cookie"); !slices.Equal(got, cookies) {
			t.Errorf("%s: Set-Cookie %v, want %v", tc.path, got, cookies)
		}
		if got, want := rec.Header().Get("Cache-Control"), tc.want[len(tc.want)-1]; got != want {
			t.Errorf("%s: Cache-Control %q, want %q", tc.path, got, want)
		}

		o.ran = nil
		serve(t, o.app, http.MethodGet, gosolid.DataPath+"?path="+tc.path)
		if !slices.Equal(o.ran, tc.want) {
			t.Errorf("/_data for %s: ran %v, want %v", tc.path, o.ran, tc.want)
		}
	}
}

func TestLayoutMiddlewareOrder(t *testing.T) {
	newOrderApp(t, gosolid.WithDist(fstest.MapFS{"routes.json": {Data: []byte(orderRoutes)}})).check(t)
}

// The 0.3.0 plugin wrote one level's keys in source order, with the levels
// themselves already outermost first. The App follows the file as it is.
func TestOldManifestMetaOrder(t *testing.T) {
	const old = `{"version":1,"routes":[
  {"id":"flat","path":"/flat","params":[],"module":"p","layouts":[],"meta":{"tenant":1,"auth":1},"data":{}},
  {"id":"nested","path":"/nested","params":[],"module":"p","layouts":["l1","l2"],
   "meta":{"tenant":1,"auth":1,"role":1,"audit":1},"data":{}}
]}`
	app := mustNew(t, gosolid.WithDist(fstest.MapFS{"routes.json": {Data: []byte(old)}}))
	for path, want := range map[string][]string{
		"/flat":   {"auth", "tenant"},
		"/nested": {"tenant", "auth", "role", "audit"},
	} {
		m, ok := app.Match(path)
		if !ok || !slices.Equal(m.MetaOrder, want) {
			t.Errorf("%s: MetaOrder = %v %v, want %v", path, m.MetaOrder, ok, want)
		}
	}
}

// A manifest a caller parses or builds has no key order, so NewMatcher runs
// Meta alphabetically, changes made after parsing included.
func TestManualManifestMetaOrder(t *testing.T) {
	parsed, err := gosolid.ParseRouteManifest([]byte(orderRoutes))
	if err != nil {
		t.Fatal(err)
	}
	r, _ := parsed.Route("nested")
	delete(r.Meta, "mid")
	r.Meta["omega"] = json.RawMessage(`""`)

	built := route("nested", "/nested")
	built.Layouts = []string{"l1", "l2", "l3"}
	built.Meta = map[string]json.RawMessage{"zeta": nil, "omega": nil, "beta": nil, "alpha": nil}

	for name, m := range map[string]gosolid.RouteManifest{"parsed": *parsed, "built": manifest(built)} {
		rm, ok, err := mustMatcher(t, m).Match("/nested")
		if err != nil || !ok {
			t.Fatalf("%s: Match = %v %v", name, ok, err)
		}
		if want := []string{"alpha", "beta", "omega", "zeta"}; !slices.Equal(rm.MetaOrder, want) {
			t.Errorf("%s: MetaOrder = %v, want %v", name, rm.MetaOrder, want)
		}
	}
}

// ParseRouteManifest returns only what the exported fields hold. The unkeyed
// literal stops compiling if RouteEntry gains a field.
func TestParseRouteManifestEquality(t *testing.T) {
	got, err := gosolid.ParseRouteManifest([]byte(`{"version":1,"routes":[
  {"id":"a","path":"/a","params":[],"module":"p","layouts":["l"],"meta":{"zeta":1,"alpha":2},"data":{}}]}`))
	if err != nil {
		t.Fatal(err)
	}
	want := &gosolid.RouteManifest{Version: 1, Routes: []gosolid.RouteEntry{{
		"a", "/a", []string{}, false, "p", []string{"l"},
		map[string]json.RawMessage{"alpha": json.RawMessage(`2`), "zeta": json.RawMessage(`1`)},
		map[string]gosolid.DataDescriptor{},
	}}}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("ParseRouteManifest = %+v, want %+v", got, want)
	}
}
