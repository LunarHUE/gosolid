package gosolid_test

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/lunarhue/gosolid/go/gosolid"
)

// failureRoutes has a required and an optional key on the page, a layout
// key, and a not-found page with data of its own.
const failureRoutes = `{"version":1,"routes":[
  {"id":"item","path":"/items/{id}","params":["id"],"module":"i","layouts":["l"],"meta":{},
   "data":{"$layout[0].org":{"capability":"org"},
           "item":{"capability":"item"},
           "extra":{"capability":"extra","optional":true}}},
  {"id":"other","path":"/other","params":[],"module":"o","layouts":[],"meta":{},"data":{"side":{"capability":"side"}}},
  {"id":"not-found","path":"/404","params":[],"module":"nf","layouts":[],"meta":{},"data":{"popular":{"capability":"popular"}}}
]}`

// failureApp returns an app whose loaders fail with fails[name], and whose
// runtime loads calls, as scriptRuntime takes them, before it writes.
func failureApp(t *testing.T, fails map[string]error, calls ...string) *gosolid.App {
	t.Helper()
	rt := &holdRuntime{scriptRuntime{calls: calls}}
	app := mustNew(t, gosolid.WithDist(fstest.MapFS{"routes.json": {Data: []byte(failureRoutes)}}), gosolid.WithRuntime(rt))
	for _, name := range []string{"org", "item", "extra", "side", "popular"} {
		app.Handle(name, gosolid.NewLoaderNoInput(func(context.Context) (string, error) { return name, fails[name] }))
	}
	return app
}

var errSecret = errors.New("db password is hunter2")

// holdRuntime loads every key before it writes, as a shell that waits does.
type holdRuntime struct{ scriptRuntime }

func (h *holdRuntime) Render(ctx context.Context, req gosolid.RenderRequest, data gosolid.DataFunc, out io.Writer) error {
	var b bytes.Buffer
	if err := h.scriptRuntime.Render(ctx, req, data, &b); err != nil {
		return err
	}
	_, err := out.Write(b.Bytes())
	return err
}

func TestRequiredLoaderStatus(t *testing.T) {
	gone := gosolid.Status(http.StatusGone)
	for _, tt := range []struct {
		name  string
		fails map[string]error
		want  int
	}{
		{"all load", nil, http.StatusOK},
		{"required not found", map[string]error{"item": fmt.Errorf("item: %w", gosolid.ErrNotFound)}, http.StatusNotFound},
		{"required error", map[string]error{"item": errSecret}, http.StatusInternalServerError},
		{"required status", map[string]error{"item": gone}, http.StatusGone},
		{"optional not found", map[string]error{"extra": gosolid.ErrNotFound}, http.StatusOK},
		{"optional error", map[string]error{"extra": errSecret}, http.StatusOK},
		{"optional redirect", map[string]error{"extra": gosolid.Redirect("/login")}, http.StatusFound},
		{"layout before page", map[string]error{"item": gosolid.ErrNotFound, "org": errSecret}, http.StatusInternalServerError},
		{"redirect before failures", map[string]error{"org": errSecret, "item": gosolid.Redirect("/login")}, http.StatusFound},
		{"secondary view not found", map[string]error{"side": gosolid.ErrNotFound}, http.StatusOK},
		{"secondary view error", map[string]error{"side": errSecret}, http.StatusOK},
		{"primary and secondary", map[string]error{"side": errSecret, "item": gosolid.ErrNotFound}, http.StatusNotFound},
		{"not-found page's data", map[string]error{"item": gosolid.ErrNotFound, "popular": errSecret}, http.StatusNotFound},
	} {
		t.Run(tt.name, func(t *testing.T) {
			app := failureApp(t, tt.fails, "item", "extra", "$layout[0].org", "1/side", "$not-found.popular")
			app.ResolveViews(func(r *http.Request) []gosolid.ViewRequest {
				return []gosolid.ViewRequest{{Name: "page", Path: r.URL.EscapedPath()}, {Name: "peek", Path: "/other"}}
			})
			rec := serve(t, app, http.MethodGet, "/items/i1")
			if rec.Code != tt.want {
				t.Errorf("status = %d, want %d", rec.Code, tt.want)
			}
			if strings.Contains(rec.Body.String(), "hunter2") {
				t.Errorf("body leaks the error: %s", rec.Body.String())
			}
		})
	}
}

// The not-found page's data loads under its own prefix, for the not-found
// page alone.
func TestRenderNotFoundPageData(t *testing.T) {
	app := failureApp(t, nil, "$not-found.popular", "popular", "$not-found.item")
	rec := serve(t, app, http.MethodGet, "/items/i1")
	if want := `$not-found.popular="popular";popular=undeclared;$not-found.item=undeclared;`; rec.Body.String() != want {
		t.Errorf("body = %s, want %s", rec.Body.String(), want)
	}
	// A path nothing matches is a 404 whatever its page's data does.
	app = failureApp(t, map[string]error{"popular": errSecret}, "popular")
	if rec := serve(t, app, http.MethodGet, "/nowhere"); rec.Code != http.StatusNotFound {
		t.Errorf("unmatched path with failing data = %d, want 404", rec.Code)
	}
}

// A result that can't be JSON, or a panic, is a 500 like any other error.
func TestUnencodableRequiredData(t *testing.T) {
	for name, load := range map[string]func(context.Context) (any, error){
		"NaN":   func(context.Context) (any, error) { return math.NaN(), nil },
		"panic": func(context.Context) (any, error) { panic("loader bug") },
	} {
		app := mustNew(t, gosolid.WithDist(fstest.MapFS{"routes.json": {Data: []byte(
			`{"version":1,"routes":[{"id":"p","path":"/p","params":[],"module":"p","layouts":[],"meta":{},"data":{"n":{"capability":"n"}}}]}`,
		)}}), gosolid.WithRuntime(&scriptRuntime{calls: []string{"n"}}))
		app.Handle("n", gosolid.NewLoaderNoInput(load))
		if rec := serve(t, app, http.MethodGet, "/p"); rec.Code != http.StatusInternalServerError || rec.Body.String() != "n=error;" {
			t.Errorf("%s: %d %q", name, rec.Code, rec.Body.String())
		}
	}
}

func TestDataFailureFrames(t *testing.T) {
	m, err := gosolid.ParseRouteManifest([]byte(failureRoutes))
	if err != nil {
		t.Fatal(err)
	}
	stream := func(fails map[string]error) []gosolid.DataStreamFrame {
		return checkStream(t, m, dataGet(t, failureApp(t, fails), "/items/i1", nil).Body.String())
	}

	frames := stream(map[string]error{"item": gosolid.ErrNotFound})
	if f := dataByKey(frames)["$not-found.popular"]; f.OK == nil || !*f.OK {
		t.Errorf("a required not_found sent no not-found page data: %+v", frames)
	}
	for name, fails := range map[string]map[string]error{
		"nothing failed":     nil,
		"required error":     {"item": errSecret},
		"optional not found": {"extra": gosolid.ErrNotFound},
	} {
		if _, ok := dataByKey(stream(fails))["$not-found.popular"]; ok {
			t.Errorf("%s: the stream has the not-found page's data", name)
		}
	}

	frames = stream(map[string]error{"item": gosolid.Redirect("/login")})
	if last := frames[len(frames)-1]; last.Type != gosolid.FrameRedirect || last.Location != "/login" {
		t.Errorf("last frame = %+v, want the loader's redirect", last)
	}
	// An off-origin redirect can't go in a frame.
	frames = stream(map[string]error{"item": gosolid.ExternalRedirect("https://sso.example/")})
	if f := dataByKey(frames)["item"]; f.Error == nil || f.Error.Code != gosolid.ErrCodeLoaderFailed {
		t.Errorf("external redirect = %+v, want loader_failed", f)
	}
}
