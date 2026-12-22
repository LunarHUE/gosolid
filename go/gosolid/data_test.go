package gosolid_test

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"testing/fstest"
	"time"

	"github.com/lunarhue/gosolid/go/gosolid"
)

const dataRoutes = `{"version":1,"routes":[
  {"id":"overview","path":"/","params":[],"module":"o","layouts":[],"meta":{},
   "data":{"fast":{"capability":"fast"},"slow":{"capability":"slow"}}},
  {"id":"machine","path":"/machines/{id}","params":["id"],"module":"m","layouts":[],
   "meta":{"auth":{"session":"required"}},
   "data":{"summary":{"capability":"machine.get","input":{"id":{"$param":"id"}}}}},
  {"id":"admin","path":"/admin","params":[],"module":"a","layouts":[],
   "meta":{"auth":{"session":"forbidden"}},"data":{"secret":{"capability":"count"}}},
  {"id":"failing","path":"/failing","params":[],"module":"f","layouts":[],
   "meta":{"guard":{"mode":"fail"}},"data":{"secret":{"capability":"count"}}},
  {"id":"sso","path":"/sso","params":[],"module":"s","layouts":[],
   "meta":{"guard":{"mode":"external"}},"data":{"secret":{"capability":"count"}}},
  {"id":"errors","path":"/errors","params":[],"module":"e","layouts":[],"meta":{},
   "data":{"missing":{"capability":"missing"},"denied":{"capability":"denied"},
           "boom":{"capability":"boom"},"panics":{"capability":"panics"},
           "unencodable":{"capability":"unencodable"},"unregistered":{"capability":"nope.secret"}}},
  {"id":"hang","path":"/hang","params":[],"module":"h","layouts":[],"meta":{},
   "data":{"ignores":{"capability":"ignores"},"honors":{"capability":"honors"},"quick":{"capability":"quick"}}},
  {"id":"plain","path":"/plain","params":[],"module":"p","layouts":[],"meta":{},"data":{}}
]}`

func dataManifest(t *testing.T) *gosolid.RouteManifest {
	t.Helper()
	m, err := gosolid.ParseRouteManifest([]byte(dataRoutes))
	if err != nil {
		t.Fatal(err)
	}
	return m
}

// newDataApp returns an app serving dataRoutes, logging to logs, with no
// build ID unless opts set one.
func newDataApp(t *testing.T, logs *bytes.Buffer, opts ...gosolid.Option) *gosolid.App {
	t.Helper()
	opts = append([]gosolid.Option{
		gosolid.WithBuildID(""),
		gosolid.WithLogger(gosolid.LoggerConfig{Handler: slog.NewTextHandler(logs, nil)}),
	}, opts...)
	return mustNew(t, append([]gosolid.Option{gosolid.WithDist(fstest.MapFS{"routes.json": {Data: []byte(dataRoutes)}})}, opts...)...)
}

func dataGet(t *testing.T, h http.Handler, path string, header http.Header) *httptest.ResponseRecorder {
	t.Helper()
	rec := httptest.NewRecorder()
	r := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/_data?path="+url.QueryEscape(path), http.NoBody)
	for k, v := range header {
		r.Header[k] = v
	}
	h.ServeHTTP(rec, r)
	return rec
}

// checkStream parses body as a /_data stream, checks it against the
// manifest and returns its frames.
func checkStream(t *testing.T, m *gosolid.RouteManifest, body string) []gosolid.DataStreamFrame {
	t.Helper()
	frames, err := gosolid.ParseDataStream(strings.NewReader(body))
	if err != nil {
		t.Fatalf("ParseDataStream: %v\n%s", err, body)
	}
	if err := m.CheckStream(frames); err != nil {
		t.Fatalf("CheckStream: %v\n%s", err, body)
	}
	return frames
}

func checkStreamHeaders(t *testing.T, h http.Header) {
	t.Helper()
	for name, want := range map[string]string{
		"Content-Type":           "application/x-ndjson; charset=utf-8",
		"X-Content-Type-Options": "nosniff",
		"Cache-Control":          "no-store",
	} {
		if got := h.Get(name); got != want {
			t.Errorf("%s = %q, want %q", name, got, want)
		}
	}
}

func dataByKey(frames []gosolid.DataStreamFrame) map[string]gosolid.DataStreamFrame {
	out := map[string]gosolid.DataStreamFrame{}
	for i := range frames {
		if frames[i].Type == gosolid.FrameData {
			out[frames[i].Key] = frames[i]
		}
	}
	return out
}

// TestDataStreamsOverTCP reads /_data from a real server and checks that
// the match frame and the fast loader's frame arrive while the slow loader
// is still blocked.
func TestDataStreamsOverTCP(t *testing.T) {
	var logs bytes.Buffer
	app := newDataApp(t, &logs, gosolid.WithBuildID("b42"))
	release := make(chan struct{})
	var slowDone atomic.Bool
	app.Handle("fast", gosolid.NewLoaderNoInput(func(context.Context) (string, error) { return "quick", nil }))
	app.Handle("slow", gosolid.NewLoaderNoInput(func(ctx context.Context) ([]int, error) {
		select {
		case <-release:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
		slowDone.Store(true)
		return []int{1, 2, 3}, nil
	}))
	srv := httptest.NewServer(app)
	t.Cleanup(srv.Close)

	req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, srv.URL+"/_data?path=/", http.NoBody)
	if err != nil {
		t.Fatal(err)
	}
	resp, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	checkStreamHeaders(t, resp.Header)
	if got := resp.Header.Get(gosolid.HeaderBuildID); got != "b42" {
		t.Errorf("X-Build-ID = %q", got)
	}

	br := bufio.NewReader(resp.Body)
	var body strings.Builder
	readLine := func() string {
		t.Helper()
		line, err := br.ReadString('\n')
		if err != nil {
			t.Fatalf("read: %v (so far %q)", err, body.String())
		}
		body.WriteString(line)
		return line
	}
	if line := readLine(); line != `{"type":"match","buildId":"b42","route":"overview","params":{}}`+"\n" {
		t.Errorf("first line %q", line)
	}
	if line := readLine(); line != `{"type":"data","key":"fast","ok":true,"data":"quick"}`+"\n" {
		t.Errorf("second line %q", line)
	}
	if slowDone.Load() {
		t.Fatal("slow loader finished before the fast frame was read")
	}
	close(release)
	rest, err := io.ReadAll(br)
	if err != nil {
		t.Fatal(err)
	}
	body.Write(rest)
	if want := `{"type":"data","key":"slow","ok":true,"data":[1,2,3]}` + "\n" + `{"type":"done"}` + "\n"; string(rest) != want {
		t.Errorf("rest %q, want %q", rest, want)
	}
	checkStream(t, dataManifest(t), body.String())
}

// TestDataClientDisconnectCancelsLoaders closes the response after the
// match frame and checks that the running loader sees its ctx canceled.
func TestDataClientDisconnectCancelsLoaders(t *testing.T) {
	var logs bytes.Buffer
	app := newDataApp(t, &logs)
	canceled := make(chan error, 2)
	block := func(ctx context.Context) (string, error) {
		<-ctx.Done()
		canceled <- ctx.Err()
		return "", ctx.Err()
	}
	app.Handle("fast", gosolid.NewLoaderNoInput(block))
	app.Handle("slow", gosolid.NewLoaderNoInput(block))
	srv := httptest.NewServer(app)
	t.Cleanup(srv.Close)

	req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, srv.URL+"/_data?path=/", http.NoBody)
	if err != nil {
		t.Fatal(err)
	}
	resp, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := bufio.NewReader(resp.Body).ReadString('\n'); err != nil {
		t.Fatal(err)
	}
	if err := resp.Body.Close(); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		select {
		case err := <-canceled:
			if !errors.Is(err, context.Canceled) {
				t.Errorf("loader ctx error %v, want context.Canceled", err)
			}
		case <-time.After(2 * time.Second):
			t.Fatal("loader ctx not canceled after the client went away")
		}
	}
}

// TestDataTimeout checks that keys still running at DataTimeout get a
// timeout frame, including a loader that ignores its ctx, and that the
// stream still ends with done.
func TestDataTimeout(t *testing.T) {
	var logs bytes.Buffer
	app := newDataApp(t, &logs, gosolid.WithLimits(gosolid.Limits{DataTimeout: 50 * time.Millisecond}))
	stuck := make(chan struct{})
	t.Cleanup(func() { close(stuck) })
	app.Handle("ignores", gosolid.NewLoaderNoInput(func(context.Context) (string, error) {
		<-stuck
		return "late", nil
	}))
	app.Handle("honors", gosolid.NewLoaderNoInput(func(ctx context.Context) (string, error) {
		<-ctx.Done()
		return "", ctx.Err()
	}))
	app.Handle("quick", gosolid.NewLoaderNoInput(func(context.Context) (int, error) { return 7, nil }))

	start := time.Now()
	rec := dataGet(t, app, "/hang", nil)
	if elapsed := time.Since(start); elapsed > 2*time.Second {
		t.Errorf("stream took %v, want it to end soon after the 50ms deadline", elapsed)
	}
	frames := checkStream(t, dataManifest(t), rec.Body.String())
	got := dataByKey(frames)
	for _, key := range []string{"ignores", "honors"} {
		f := got[key]
		if f.OK == nil || *f.OK || f.Error == nil || f.Error.Code != gosolid.ErrCodeTimeout || f.Error.Message != "" {
			t.Errorf("%s frame %+v, want a bare timeout error", key, f)
		}
	}
	if f := got["quick"]; f.OK == nil || !*f.OK || string(f.Data) != "7" {
		t.Errorf("quick frame %+v", f)
	}
	if strings.Contains(rec.Body.String(), "deadline") {
		t.Errorf("error text leaked: %s", rec.Body.String())
	}
}

// TestDataMiddleware checks that a denied request ends with one control
// frame and runs no loader, and that an allowed one gives loaders the
// middleware's context.
func TestDataMiddleware(t *testing.T) {
	var logs bytes.Buffer
	app := newDataApp(t, &logs)
	app.Use("auth", authMW)
	app.Use("guard", guardMW)
	var calls atomic.Int32
	app.Handle("count", gosolid.NewLoaderNoInput(func(context.Context) (int, error) {
		calls.Add(1)
		return 1, nil
	}))
	app.Handle("machine.get", gosolid.NewLoader(func(ctx context.Context, in machineInput) (map[string]string, error) {
		calls.Add(1)
		v, _ := authMW.FromContext(ctx)
		return map[string]string{"id": in.ID, "viewer": v.Viewer}, nil
	}))
	m := dataManifest(t)

	denied := []struct {
		path string
		want gosolid.DataStreamFrame
	}{
		{"/machines/m1", gosolid.DataStreamFrame{Type: gosolid.FrameRedirect, Location: "/login?next=/machines/m1"}},
		{"/admin", gosolid.DataStreamFrame{Type: gosolid.FrameStatus, Status: http.StatusForbidden}},
		{"/failing", gosolid.DataStreamFrame{Type: gosolid.FrameStatus, Status: http.StatusInternalServerError}},
		{"/sso", gosolid.DataStreamFrame{Type: gosolid.FrameStatus, Status: http.StatusInternalServerError}},
	}
	for _, tt := range denied {
		t.Run(tt.path, func(t *testing.T) {
			rec := dataGet(t, app, tt.path, nil)
			checkStreamHeaders(t, rec.Header())
			frames := checkStream(t, m, rec.Body.String())
			// Nothing about the route goes out before middleware lets
			// the request through: no match frame, no ID, no params.
			if len(frames) != 1 || frames[0].Type != tt.want.Type || frames[0].Location != tt.want.Location || frames[0].Status != tt.want.Status {
				t.Errorf("frames %+v, want only %+v", frames, tt.want)
			}
			if strings.Contains(rec.Body.String(), `"match"`) || strings.Contains(rec.Body.String(), `"machine`) {
				t.Errorf("denied stream names the route: %s", rec.Body.String())
			}
			if n := calls.Load(); n != 0 {
				t.Errorf("%d loaders ran for a denied request", n)
			}
			for _, secret := range []string{"database down", "id.example.com"} {
				if strings.Contains(rec.Body.String(), secret) {
					t.Errorf("body leaks %q: %s", secret, rec.Body.String())
				}
			}
		})
	}
	if !strings.Contains(logs.String(), "database down") {
		t.Errorf("middleware failure not logged: %s", logs.String())
	}

	rec := dataGet(t, app, "/machines/m1", http.Header{"X-User": {"ada"}})
	frames := checkStream(t, m, rec.Body.String())
	if f := dataByKey(frames)["summary"]; string(f.Data) != `{"id":"m1","viewer":"ada"}` {
		t.Errorf("summary frame %+v", f)
	}
	if frames[0].Params["id"] != "m1" {
		t.Errorf("match frame %+v", frames[0])
	}
}

// TestDataErrorsRedacted checks the code each kind of loader failure maps
// to and that no error text reaches the body.
func TestDataErrorsRedacted(t *testing.T) {
	var logs bytes.Buffer
	app := newDataApp(t, &logs)
	app.Handle("missing", gosolid.NewLoaderNoInput(func(context.Context) (string, error) {
		return "", errors.Join(errors.New("row 9 secret-missing"), gosolid.Status(http.StatusNotFound))
	}))
	app.Handle("denied", gosolid.NewLoaderNoInput(func(context.Context) (string, error) {
		return "", gosolid.Status(http.StatusForbidden)
	}))
	app.Handle("boom", gosolid.NewLoaderNoInput(func(context.Context) (string, error) {
		return "", errors.New("dial db: password=hunter2")
	}))
	app.Handle("panics", gosolid.NewLoaderNoInput(func(context.Context) (string, error) {
		panic("secret panic value")
	}))
	app.Handle("unencodable", gosolid.NewLoaderNoInput(func(context.Context) (func(), error) {
		return func() {}, nil
	}))

	rec := dataGet(t, app, "/errors", nil)
	body := rec.Body.String()
	frames := checkStream(t, dataManifest(t), body)
	want := map[string]gosolid.ErrorCode{
		"missing":      gosolid.ErrCodeNotFound,
		"denied":       gosolid.ErrCodeForbidden,
		"boom":         gosolid.ErrCodeLoaderFailed,
		"panics":       gosolid.ErrCodeLoaderFailed,
		"unencodable":  gosolid.ErrCodeLoaderFailed,
		"unregistered": gosolid.ErrCodeLoaderFailed,
	}
	got := dataByKey(frames)
	for key, code := range want {
		f := got[key]
		if f.Error == nil || f.Error.Code != code || f.Error.Message != "" {
			t.Errorf("%s frame %+v, want code %s and no message", key, f, code)
		}
	}
	for _, secret := range []string{"secret", "hunter2", "nope", "func()"} {
		if strings.Contains(body, secret) {
			t.Errorf("body leaks %q: %s", secret, body)
		}
	}
	for _, logged := range []string{"hunter2", "secret panic value", "secret-missing", "nope.secret"} {
		if !strings.Contains(logs.String(), logged) {
			t.Errorf("log lacks %q: %s", logged, logs.String())
		}
	}
}

func TestDataBadPath(t *testing.T) {
	var logs bytes.Buffer
	app := newDataApp(t, &logs)
	for _, target := range []string{
		"/_data",
		"/_data?path=",
		"/_data?path=machines/x",
		"/_data?path=/../etc/passwd",
		"/_data?path=/machines/%252e%252e",
		"/_data?path=/a%2500b",
		"/_data?path=/a%0Ab",
		"/_data?path=//evil.com",
		"/_data?path=/a%5Cb",
		"/_data?path=/&path=/plain",
		"/_data?path=%zz",
	} {
		rec := serve(t, app, http.MethodGet, target)
		if rec.Code != http.StatusBadRequest || strings.TrimSpace(rec.Body.String()) != `{"error":"bad_path"}` {
			t.Errorf("%s = %d %q, want 400 bad_path", target, rec.Code, rec.Body.String())
		}
		if got := rec.Header().Get("X-Content-Type-Options"); got != "nosniff" {
			t.Errorf("%s: X-Content-Type-Options = %q", target, got)
		}
	}
	if rec := serve(t, app, http.MethodPost, "/_data?path=/plain"); rec.Code != http.StatusMethodNotAllowed {
		t.Errorf("POST = %d", rec.Code)
	}
}

func TestDataNoRoute(t *testing.T) {
	var logs bytes.Buffer
	app := newDataApp(t, &logs)
	for _, path := range []string{"/nowhere", "/machines/m1/logs", "/machines"} {
		rec := dataGet(t, app, path, nil)
		if rec.Code != http.StatusNotFound || strings.TrimSpace(rec.Body.String()) != `{"error":"no_route"}` {
			t.Errorf("%s = %d %q, want 404 no_route", path, rec.Code, rec.Body.String())
		}
	}

	// With a not-found route, an unmatched path streams that route, still
	// with status 404, and its middleware runs.
	routes := `{"version":1,"routes":[
	  {"id":"not-found","path":"/404","params":[],"module":"nf","layouts":[],"meta":{"auth":{}},
	   "data":{"hint":{"capability":"hint"}}}]}`
	nf := mustNew(t, gosolid.WithDist(fstest.MapFS{"routes.json": {Data: []byte(routes)}}))
	nf.Use("auth", authMW)
	nf.Handle("hint", gosolid.NewLoaderNoInput(func(context.Context) (string, error) { return "try /", nil }))
	rec := dataGet(t, nf, "/nowhere", nil)
	if rec.Code != http.StatusNotFound {
		t.Errorf("not-found route status %d", rec.Code)
	}
	m, err := gosolid.ParseRouteManifest([]byte(routes))
	if err != nil {
		t.Fatal(err)
	}
	frames := checkStream(t, m, rec.Body.String())
	if frames[0].Route != gosolid.NotFoundRouteID || string(dataByKey(frames)["hint"].Data) != `"try /"` {
		t.Errorf("frames %+v", frames)
	}

	// Without routes.json nothing matches.
	if rec := serve(t, mustNew(t), http.MethodGet, "/_data?path=/"); rec.Code != http.StatusNotFound {
		t.Errorf("no routes.json = %d", rec.Code)
	}
}

// TestDataOptionalSplat loads a [[...slug]] route on its base path and on
// a nested one.
func TestDataOptionalSplat(t *testing.T) {
	routes := `{"version":1,"routes":[
	  {"id":"docs","path":"/docs/{slug...}","params":["slug"],"optionalSplat":true,"module":"d","layouts":[],"meta":{},
	   "data":{"page":{"capability":"docs.page","input":{"slug":{"$param":"slug"}}}}}]}`
	m, err := gosolid.ParseRouteManifest([]byte(routes))
	if err != nil {
		t.Fatal(err)
	}
	app := mustNew(t, gosolid.WithDist(fstest.MapFS{"routes.json": {Data: []byte(routes)}}))
	type docsInput struct {
		Slug string `json:"slug"`
	}
	app.Handle("docs.page", gosolid.NewLoader(func(_ context.Context, in docsInput) (string, error) { return "page:" + in.Slug, nil }))
	for path, slug := range map[string]string{"/docs": "", "/docs/": "", "/docs/a/b/c": "a/b/c"} {
		rec := dataGet(t, app, path, nil)
		if rec.Code != http.StatusOK {
			t.Errorf("%s = %d %s", path, rec.Code, rec.Body.String())
			continue
		}
		frames := checkStream(t, m, rec.Body.String())
		if frames[0].Route != "docs" || frames[0].Params["slug"] != slug {
			t.Errorf("%s: match %+v", path, frames[0])
		}
		if got := string(dataByKey(frames)["page"].Data); got != `"page:`+slug+`"` {
			t.Errorf("%s: page = %s", path, got)
		}
	}
	if rec := dataGet(t, app, "/doc", nil); rec.Code != http.StatusNotFound {
		t.Errorf("/doc = %d", rec.Code)
	}
}

func TestDataBuildID(t *testing.T) {
	var logs bytes.Buffer
	m := dataManifest(t)
	rec := dataGet(t, newDataApp(t, &logs), "/plain", nil)
	if _, ok := rec.Header()[http.CanonicalHeaderKey(gosolid.HeaderBuildID)]; ok {
		t.Errorf("X-Build-ID set without a build ID: %q", rec.Header().Get(gosolid.HeaderBuildID))
	}
	frames := checkStream(t, m, rec.Body.String())
	if frames[0].BuildID != gosolid.DevBuildID || len(frames) != 2 || frames[1].Type != gosolid.FrameDone {
		t.Errorf("frames %+v", frames)
	}
	if !strings.Contains(rec.Body.String(), `"params":{}`) {
		t.Errorf("match frame without params: %s", rec.Body.String())
	}

	rec = dataGet(t, newDataApp(t, &logs, gosolid.WithBuildID("v7")), "/plain", nil)
	checkStreamHeaders(t, rec.Header())
	if got := rec.Header().Get(gosolid.HeaderBuildID); got != "v7" {
		t.Errorf("X-Build-ID = %q", got)
	}
	if frames := checkStream(t, m, rec.Body.String()); frames[0].BuildID != "v7" {
		t.Errorf("match frame %+v", frames[0])
	}
}

// TestDataFramesMatchJSONShapes decodes every line of a full stream as
// plain JSON too, so the wire form doesn't depend on Go's decoder.
func TestDataFramesMatchJSONShapes(t *testing.T) {
	var logs bytes.Buffer
	app := newDataApp(t, &logs)
	app.Use("auth", authMW)
	app.Handle("machine.get", gosolid.NewLoader(func(_ context.Context, in machineInput) (machine, error) {
		return machine{ID: in.ID, Online: true}, nil
	}))
	rec := dataGet(t, app, "/machines/m%2F1", http.Header{"X-User": {"ada"}})
	lines := strings.Split(strings.TrimSuffix(rec.Body.String(), "\n"), "\n")
	want := []string{
		`{"type":"match","buildId":"dev","route":"machine","params":{"id":"m/1"}}`,
		`{"type":"context","context":{"auth":{"viewer":"ada"}}}`,
		`{"type":"data","key":"summary","ok":true,"data":{"id":"m/1","online":true}}`,
		`{"type":"done"}`,
	}
	if strings.Join(lines, "\n") != strings.Join(want, "\n") {
		t.Errorf("stream\n%s\nwant\n%s", strings.Join(lines, "\n"), strings.Join(want, "\n"))
	}
	for _, l := range lines {
		var v map[string]any
		if err := json.Unmarshal([]byte(l), &v); err != nil {
			t.Errorf("line %q: %v", l, err)
		}
	}
}

const contextRoutes = `{"version":1,"routes":[
  {"id":"org","path":"/org/{orgId}","params":["orgId"],"module":"o","layouts":["l"],
   "meta":{"auth":{"session":"optional"},"org":{}},
   "data":{"summary":{"capability":"org.get","input":{"id":{"$param":"orgId"}}}}},
  {"id":"locked","path":"/locked","params":[],"module":"k","layouts":["l"],
   "meta":{"auth":{"session":"required"},"org":{}},"data":{"secret":{"capability":"org.get","input":{"id":"x"}}}},
  {"id":"banned","path":"/banned","params":[],"module":"b","layouts":["l"],
   "meta":{"auth":{"session":"forbidden"}},"data":{}},
  {"id":"public","path":"/public","params":[],"module":"p","layouts":[],"meta":{},
   "data":{"summary":{"capability":"org.get","input":{"id":"pub"}}}},
  {"id":"odd","path":"/odd","params":[],"module":"d","layouts":[],"meta":{"odd":{}},"data":{}}
]}`

type orgCtx struct {
	Org string `json:"org"`
}

// orgMW gives the org the route's orgId param names.
var orgMW = gosolid.NewMiddleware(func(_ context.Context, r *http.Request, _ struct{}) (orgCtx, orgCtx, error) {
	return orgCtx{Org: r.PathValue("orgId")}, orgCtx{Org: r.PathValue("orgId")}, nil
})

// oddMW returns a value encoding/json can't write.
var oddMW = gosolid.NewMiddleware(func(context.Context, *http.Request, struct{}) (struct{}, func(), error) {
	return struct{}{}, func() {}, nil
})

func newContextApp(t *testing.T, logs *bytes.Buffer) (*gosolid.App, *gosolid.RouteManifest) {
	t.Helper()
	m, err := gosolid.ParseRouteManifest([]byte(contextRoutes))
	if err != nil {
		t.Fatal(err)
	}
	app := mustNew(t, gosolid.WithDist(fstest.MapFS{"routes.json": {Data: []byte(contextRoutes)}}), gosolid.WithLogger(gosolid.LoggerConfig{Handler: slog.NewTextHandler(logs, nil)}))
	app.Use("auth", authMW)
	app.Use("org", orgMW)
	app.Use("odd", oddMW)
	app.Handle("org.get", gosolid.NewLoader(func(ctx context.Context, in machineInput) (string, error) {
		o, _ := orgMW.FromContext(ctx)
		return in.ID + "/" + o.Org, nil
	}))
	return app, m
}

func frameTypes(frames []gosolid.DataStreamFrame) string {
	types := make([]string, len(frames))
	for i := range frames {
		types[i] = string(frames[i].Type)
	}
	return strings.Join(types, ",")
}

// TestDataContextFrame checks that an allowed request gets the middleware
// context right after match and before any data, freshly computed for each
// path, and that a route without middleware values gets no context frame.
func TestDataContextFrame(t *testing.T) {
	var logs bytes.Buffer
	app, m := newContextApp(t, &logs)
	for _, org := range []string{"acme", "globex"} {
		t.Run(org, func(t *testing.T) {
			rec := dataGet(t, app, "/org/"+org, http.Header{"X-User": {"ada"}})
			frames := checkStream(t, m, rec.Body.String())
			if got := frameTypes(frames); got != "match,context,data,done" {
				t.Fatalf("frames %s\n%s", got, rec.Body.String())
			}
			want := `{"auth":{"viewer":"ada"},"org":{"org":"` + org + `"}}`
			if got := string(frames[1].Context); got != want {
				t.Errorf("context %s, want %s", got, want)
			}
			if got := string(frames[2].Data); got != `"`+org+"/"+org+`"` {
				t.Errorf("summary %s", got)
			}
		})
	}

	rec := dataGet(t, app, "/org/acme", nil)
	frames := checkStream(t, m, rec.Body.String())
	if got := string(frames[1].Context); got != `{"auth":{"viewer":""},"org":{"org":"acme"}}` {
		t.Errorf("signed-out context %s", got)
	}

	rec = dataGet(t, app, "/public", http.Header{"X-User": {"ada"}})
	frames = checkStream(t, m, rec.Body.String())
	if got := frameTypes(frames); got != "match,data,done" {
		t.Errorf("route without middleware: frames %s", got)
	}
}

// TestDataContextDenied checks that a request the middleware turns away
// never carries a context frame, even when an earlier middleware ran.
func TestDataContextDenied(t *testing.T) {
	var logs bytes.Buffer
	app, m := newContextApp(t, &logs)
	for path, want := range map[string]gosolid.FrameType{
		"/locked": gosolid.FrameRedirect,
		"/banned": gosolid.FrameStatus,
	} {
		t.Run(path, func(t *testing.T) {
			rec := dataGet(t, app, path, nil)
			frames := checkStream(t, m, rec.Body.String())
			if got := frameTypes(frames); got != string(want) {
				t.Errorf("frames %s, want %s", got, want)
			}
			if strings.Contains(rec.Body.String(), `"context"`) {
				t.Errorf("denied stream carries context: %s", rec.Body.String())
			}
		})
	}
}

// TestDataContextUnencodable checks that a middleware value JSON can't
// encode ends the stream with status 500 and no data.
func TestDataContextUnencodable(t *testing.T) {
	var logs bytes.Buffer
	app, m := newContextApp(t, &logs)
	rec := dataGet(t, app, "/odd", nil)
	frames := checkStream(t, m, rec.Body.String())
	if got := frameTypes(frames); got != "status" || frames[0].Status != http.StatusInternalServerError {
		t.Errorf("frames %+v", frames)
	}
	if !strings.Contains(logs.String(), "encode middleware context") {
		t.Errorf("encode failure not logged: %s", logs.String())
	}
}
