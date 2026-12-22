package gosolid_test

import (
	"net/http"
	"testing"
	"testing/fstest"

	"github.com/lunarhue/gosolid/go/gosolid"
)

const slashRoutes = `{"version":1,"routes":[
{"id":"index","path":"/","params":[],"module":"index","layouts":[],"meta":{},"data":{}},
{"id":"vms","path":"/cluster/vms","params":[],"module":"vms","layouts":[],"meta":{},"data":{}},
{"id":"vm","path":"/cluster/vms/{id}","params":["id"],"module":"vm","layouts":[],"meta":{},"data":{}},
{"id":"files","path":"/files/{path...}","params":["path"],"module":"files","layouts":[],"meta":{},"data":{}},
{"id":"settings","path":"/settings","params":[],"module":"settings","layouts":[],"meta":{},"data":{}},
{"id":"settings-slash","path":"/settings/","params":[],"module":"settings","layouts":[],"meta":{},"data":{}},
{"id":"not-found","path":"/_not-found","params":[],"module":"nf","layouts":[],"meta":{},"data":{}}
]}`

func slashApp(t *testing.T, opts ...gosolid.Option) *gosolid.App {
	t.Helper()
	dist := fstest.MapFS{"routes.json": {Data: []byte(slashRoutes)}}
	return mustNew(t, append([]gosolid.Option{gosolid.WithDist(dist), gosolid.WithRuntime(&fakeRuntime{})}, opts...)...)
}

func TestTrailingSlashMatch(t *testing.T) {
	app := slashApp(t)
	for path, want := range map[string]string{
		"/":                 "index",
		"/cluster/vms/":     "vms",
		"/cluster/vms/abc/": "vm",
		"/files/":           "files",
		"/settings":         "settings",
		"/settings/":        "settings-slash",
	} {
		if m, ok := app.Match(path); !ok || m.Route.ID != want {
			t.Errorf("Match(%q) = %q %v, want %q", path, m.Route.ID, ok, want)
		}
	}
	if m, _ := app.Match("/cluster/vms/abc/"); m.Params["id"] != "abc" || m.ParentPath != "/cluster/vms" {
		t.Errorf("Match = %+v", m)
	}
	if m, ok := app.Match("/nowhere/"); ok {
		t.Errorf("Match(/nowhere/) = %+v", m)
	}

	// The client asks for data under the path in its address bar.
	if rec := serve(t, app, http.MethodGet, "/_data?path=/cluster/vms/"); rec.Code != http.StatusOK {
		t.Errorf("/_data = %d %s", rec.Code, rec.Body)
	}
}
