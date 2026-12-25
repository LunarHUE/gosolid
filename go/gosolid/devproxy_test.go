//go:build gosolid_dev

package gosolid_test

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/fstest"
	"time"

	"github.com/lunarhue/gosolid/go/gosolid"
)

func get(t *testing.T, client *http.Client, url string) (int, string) {
	t.Helper()
	req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, url, http.NoBody)
	if err != nil {
		t.Fatal(err)
	}
	resp, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	b, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	return resp.StatusCode, string(b)
}

func TestDevProxyForwards(t *testing.T) {
	vite := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Upgrade") == "websocket" {
			hijackEcho(t, w, r)
			return
		}
		if r.URL.Path == "/__gosolid/serves" && r.URL.Query().Get("url") == "/__open-in-editor" {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		_, _ = io.WriteString(w, "vite:"+r.URL.Path)
	}))
	defer vite.Close()
	srv := httptest.NewServer(mustNew(t, gosolid.WithDevProxy(vite.URL)))
	defer srv.Close()

	for _, path := range []string{"/@vite/client", "/src/app.tsx", "/_client/main.js", "/@fs/home/x.ts", "/node_modules/.vite/deps/solid-js.js", "/__open-in-editor"} {
		if code, body := get(t, srv.Client(), srv.URL+path); code != http.StatusOK || body != "vite:"+path {
			t.Errorf("%s = %d %q", path, code, body)
		}
	}
	for _, path := range []string{"/__gosolid/routes.json", "/__gosolid/ssr.js", "/__gosolid/server-ready"} {
		if code, body := get(t, srv.Client(), srv.URL+path); code != http.StatusNotFound || strings.Contains(body, "vite:") {
			t.Errorf("%s = %d %q", path, code, body)
		}
	}

	// Only the exact path opens the editor. The App has any other.
	for _, path := range []string{"/__open-in-editorial", "/__open-in-editor/x", "/api/__open-in-editor"} {
		if _, body := get(t, srv.Client(), srv.URL+path); strings.Contains(body, "vite:") {
			t.Errorf("%s went to Vite", path)
		}
	}

	// Vite's HMR WebSocket goes through on any path.
	conn, err := (&net.Dialer{}).DialContext(t.Context(), "tcp", strings.TrimPrefix(srv.URL, "http://"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = conn.Close() }()
	_ = conn.SetDeadline(time.Now().Add(5 * time.Second))
	_, _ = fmt.Fprintf(conn, "GET /?token=x HTTP/1.1\r\nHost: app\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n"+
		"Sec-WebSocket-Protocol: vite-hmr\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n")
	br := bufio.NewReader(conn)
	resp, err := http.ReadResponse(br, nil)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusSwitchingProtocols {
		t.Fatalf("upgrade = %d", resp.StatusCode)
	}
	_, _ = fmt.Fprint(conn, "ping\n")
	if line, err := br.ReadString('\n'); err != nil || line != "echo:ping\n" {
		t.Errorf("tunnel = %q, %v", line, err)
	}
}

// gosolid-vite 0.3.4 and older proxy /__open-in-editor to Go, so sending it
// back to them would loop.
func TestDevProxyKeepsOpenInEditorFromOldVite(t *testing.T) {
	for name, status := range map[string]int{
		"path not claimed": http.StatusNotFound,
		"no endpoint":      http.StatusOK,
	} {
		t.Run(name, func(t *testing.T) {
			var app http.Handler
			var asked, forwarded atomic.Int32
			vite := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.Path {
				case "/__gosolid/serves":
					if r.URL.Query().Get("url") == "/__open-in-editor" {
						asked.Add(1)
					}
					w.WriteHeader(status)
				case "/__open-in-editor":
					if forwarded.Add(1) > 3 {
						http.Error(w, "loop", http.StatusLoopDetected)
						return
					}
					app.ServeHTTP(w, r)
				default:
					http.NotFound(w, r)
				}
			}))
			defer vite.Close()
			app = mustNew(t, gosolid.WithDevProxy(vite.URL))
			srv := httptest.NewServer(app)
			defer srv.Close()

			code, body := get(t, srv.Client(), srv.URL+"/__open-in-editor?file=a.ts:1:2")
			if code == http.StatusLoopDetected || forwarded.Load() != 0 {
				t.Errorf("= %d %q, forwarded to Vite %d times", code, body, forwarded.Load())
			}
			if asked.Load() != 1 {
				t.Errorf("asked Vite %d times, want 1", asked.Load())
			}
		})
	}
}

// hijackEcho answers a WebSocket upgrade with 101 and then echoes lines,
// enough to show the proxy tunnels the connection both ways.
func hijackEcho(t *testing.T, w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("Sec-WebSocket-Protocol") != "vite-hmr" {
		http.Error(w, "bad protocol", http.StatusBadRequest)
		return
	}
	conn, brw, err := http.NewResponseController(w).Hijack()
	if err != nil {
		t.Error(err)
		return
	}
	defer func() { _ = conn.Close() }()
	_, _ = fmt.Fprint(brw, "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n")
	_ = brw.Flush()
	line, err := brw.ReadString('\n')
	if err != nil {
		return
	}
	_, _ = fmt.Fprint(brw, "echo:"+line)
	_ = brw.Flush()
}

func TestDevProxyForwardsImportedModules(t *testing.T) {
	var mu sync.Mutex
	var asked []string
	vite := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/__gosolid/serves" {
			_, _ = io.WriteString(w, "vite:"+r.URL.RequestURI())
			return
		}
		if r.URL.Query().Has("public") {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		u := r.URL.Query().Get("url")
		mu.Lock()
		asked = append(asked, u)
		mu.Unlock()
		switch u {
		case "/lib/helper.ts", "/data/items.json?import&t=1", "/routes/%5Bid%5D/page.tsx":
			w.WriteHeader(http.StatusNoContent)
		case "/old.js":
			// A plugin without the endpoint falls through to Vite's own answer.
			_, _ = io.WriteString(w, "<!doctype html>")
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer vite.Close()
	app := mustNew(t, gosolid.WithDevProxy(vite.URL))
	request := func(method, target, header, value string) string {
		req := httptest.NewRequestWithContext(t.Context(), method, target, http.NoBody)
		if header != "" {
			req.Header.Set(header, value)
		}
		rec := httptest.NewRecorder()
		app.ServeHTTP(rec, req)
		return rec.Body.String()
	}

	for _, target := range []string{"/lib/helper.ts", "/data/items.json?import&t=1", "/routes/%5Bid%5D/page.tsx"} {
		if body := request(http.MethodGet, target, "", ""); body != "vite:"+target {
			t.Errorf("GET %s = %q, want it from Vite", target, body)
		}
	}
	for _, target := range []string{"/data/items.json", "/old.js"} {
		if body := request(http.MethodGet, target, "", ""); strings.Contains(body, "vite:") {
			t.Errorf("GET %s went to Vite", target)
		}
	}

	// None of these can be a module, so Vite isn't asked.
	mu.Lock()
	asked = nil
	mu.Unlock()
	for _, tt := range []struct{ method, target, header, value string }{
		{http.MethodPost, "/lib/helper.ts", "", ""},
		{http.MethodGet, "/lib/helper.ts", "Sec-Fetch-Dest", "document"},
		{http.MethodGet, "/lib/helper.ts", "Sec-Fetch-Mode", "navigate"},
		{http.MethodGet, "/lib/helper", "", ""},
	} {
		if body := request(tt.method, tt.target, tt.header, tt.value); strings.Contains(body, "vite:") {
			t.Errorf("%s %s (%s) went to Vite", tt.method, tt.target, tt.header)
		}
	}
	mu.Lock()
	defer mu.Unlock()
	if len(asked) != 0 {
		t.Errorf("asked Vite about %q", asked)
	}
}

func TestWithDevProxyValidation(t *testing.T) {
	for _, bad := range []string{"ftp://x", "http://", "localhost:5173", "://x", "/relative"} {
		if _, err := gosolid.New(gosolid.WithDevProxy(bad)); err == nil {
			t.Errorf("WithDevProxy(%q): New returned no error", bad)
		}
	}
	// Empty turns dev mode off.
	if rec := serve(t, mustNew(t, gosolid.WithDevProxy("")), http.MethodGet, "/@vite/client"); rec.Code != http.StatusServiceUnavailable {
		t.Errorf("no dev proxy: /@vite/client = %d", rec.Code)
	}

	for url, ok := range map[string]bool{
		"http://127.0.0.1:1":      true,
		"http://localhost:1":      true,
		"http://[::1]:1":          true,
		"https://192.0.2.10:1":    false,
		"http://vite.example.com": false,
		"http://0.0.0.0:5173":     false,
	} {
		_, err := gosolid.New(gosolid.WithDevProxy(url))
		if ok && err != nil {
			t.Errorf("%s: New = %v", url, err)
		}
		if !ok && (err == nil || !strings.Contains(err.Error(), "GS819")) {
			t.Errorf("%s: New = %v, want a GS819 loopback error", url, err)
		}
	}
}

func TestDevProxyStripsCredentials(t *testing.T) {
	var got http.Header
	vite := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = r.Header.Clone()
		_, _ = io.WriteString(w, "ok")
	}))
	defer vite.Close()
	srv := httptest.NewServer(mustNew(t, gosolid.WithDevProxy(vite.URL)))
	defer srv.Close()

	req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, srv.URL+"/@fs/etc/hosts", http.NoBody)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Cookie", "session=secret")
	req.Header.Set("Authorization", "Bearer secret")
	req.Header.Set("Accept", "text/javascript")
	resp, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d", resp.StatusCode)
	}
	for _, h := range []string{"Cookie", "Authorization"} {
		if v := got.Get(h); v != "" {
			t.Errorf("dev server got %s: %q", h, v)
		}
	}
	if got.Get("Accept") != "text/javascript" {
		t.Errorf("other headers dropped too: %v", got)
	}
}

// devRuntime renders the bundle it was built from and the route's data.
type devRuntime struct {
	bundle string
	closed chan struct{}
}

func (d *devRuntime) Render(ctx context.Context, req gosolid.RenderRequest, data gosolid.DataFunc, out io.Writer) error {
	v, err := data(ctx, 0, "d")
	if err != nil {
		return err
	}
	_, err = fmt.Fprintf(out, "%s:%s:%s", d.bundle, req.URL, mustString(v))
	return err
}

func (d *devRuntime) Close() error {
	close(d.closed)
	return nil
}

// mockVite serves /__gosolid/ endpoints for one revision at a time.
type mockVite struct {
	mu        sync.Mutex
	rev       int
	routesOK  int // routes.json answered 200
	routes304 int // routes.json answered 304
	ssrFetch  int
	ready     chan struct{}
}

func (m *mockVite) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	m.mu.Lock()
	defer m.mu.Unlock()
	etag := fmt.Sprintf(`"r%d"`, m.rev)
	switch r.URL.Path {
	case gosolid.DevRoutesPath:
		w.Header().Set("ETag", etag)
		w.Header().Set(gosolid.HeaderSSRRev, fmt.Sprint(m.rev))
		if r.Header.Get("If-None-Match") == etag {
			m.routes304++
			w.WriteHeader(http.StatusNotModified)
			return
		}
		m.routesOK++
		path := map[int]string{1: "/a", 2: "/b"}[m.rev]
		_, _ = fmt.Fprintf(w, `{"version":1,"routes":[{"id":"r%d","path":%q,"params":[],"module":"m","layouts":[],"meta":{},"data":{"d":{"capability":"cap"}}}]}`, m.rev, path)
	case gosolid.DevSSRPath:
		m.ssrFetch++
		_, _ = fmt.Fprintf(w, "bundle-%d", m.rev)
	case gosolid.DevServerReadyPath:
		if r.Method == http.MethodPost && m.ready != nil {
			close(m.ready)
			m.ready = nil
		}
	default:
		http.NotFound(w, r)
	}
}

func (m *mockVite) counts() (routesOK, routes304, ssrFetch int) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.routesOK, m.routes304, m.ssrFetch
}

func TestDevHotReload(t *testing.T) {
	mv := &mockVite{rev: 1}
	vite := httptest.NewServer(mv)
	defer vite.Close()

	var mu sync.Mutex
	var built []*devRuntime
	app := mustNew(t, gosolid.WithDevProxy(vite.URL), gosolid.WithRuntimeFactory(func(rc gosolid.RuntimeConfig) (gosolid.Runtime, error) {
		mu.Lock()
		defer mu.Unlock()
		rt := &devRuntime{bundle: string(rc.Bundle), closed: make(chan struct{})}
		built = append(built, rt)
		return rt, nil
	}))
	app.Handle("cap", gosolid.NewLoader(func(context.Context, struct{}) (string, error) { return "v", nil }))

	if rec := serve(t, app, http.MethodGet, "/a"); rec.Code != http.StatusOK || rec.Body.String() != `bundle-1:/a:"v"` {
		t.Fatalf("rev 1 /a = %d %q", rec.Code, rec.Body.String())
	}
	if rec := serve(t, app, http.MethodGet, "/a"); rec.Code != http.StatusOK {
		t.Fatalf("rev 1 /a again = %d", rec.Code)
	}
	if rec := serve(t, app, http.MethodGet, "/b"); rec.Code != http.StatusNotFound {
		t.Errorf("rev 1 /b = %d", rec.Code)
	}
	if ok, notMod, ssr := mv.counts(); ok != 1 || notMod != 2 || ssr != 1 {
		t.Errorf("rev 1: routes 200=%d 304=%d, ssr fetches=%d; want 1, 2, 1", ok, notMod, ssr)
	}

	mv.mu.Lock()
	mv.rev = 2
	mv.mu.Unlock()
	if rec := serve(t, app, http.MethodGet, "/b"); rec.Code != http.StatusOK || rec.Body.String() != `bundle-2:/b:"v"` {
		t.Fatalf("rev 2 /b = %d %q", rec.Code, rec.Body.String())
	}
	if rec := serve(t, app, http.MethodGet, "/a"); rec.Code != http.StatusNotFound {
		t.Errorf("rev 2 /a = %d", rec.Code)
	}
	if rec := serve(t, app, http.MethodGet, "/_data?path=/b"); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"route":"r2"`) {
		t.Errorf("rev 2 /_data = %d %q", rec.Code, rec.Body.String())
	}
	if ok, _, ssr := mv.counts(); ok != 2 || ssr != 2 {
		t.Errorf("rev 2: routes 200=%d, ssr fetches=%d; want 2, 2", ok, ssr)
	}

	mu.Lock()
	defer mu.Unlock()
	if len(built) != 2 {
		t.Fatalf("built %d runtimes, want 2", len(built))
	}
	select {
	case <-built[0].closed:
	case <-time.After(5 * time.Second):
		t.Fatal("old runtime was not closed")
	}
	select {
	case <-built[1].closed:
		t.Error("active runtime was closed")
	default:
	}
	if err := app.Close(); err != nil {
		t.Fatal(err)
	}
	select {
	case <-built[1].closed:
	default:
		t.Error("Close left the active runtime open")
	}
}

// failingRuntime fails every render with err.
type failingRuntime struct{ err error }

func (f failingRuntime) Render(context.Context, gosolid.RenderRequest, gosolid.DataFunc, io.Writer) error {
	return f.err
}

func (failingRuntime) Close() error { return nil }

func TestDevBrowserGlobalHint(t *testing.T) {
	vite := httptest.NewServer(&mockVite{rev: 1})
	defer vite.Close()

	// The dev server can still log readiness after the request returns.
	// Capture only the synchronous render error.
	var logs bytes.Buffer
	render := errors.New("quickjs: ReferenceError: window is not defined\n    at Chart (ssr.js:10:3)")
	app := mustNew(t,
		gosolid.WithLogger(gosolid.LoggerConfig{
			Handler:            slog.NewTextHandler(&logs, &slog.HandlerOptions{Level: slog.LevelError}),
			DisableRequestLogs: true,
		}),
		gosolid.WithDevProxy(vite.URL),
		gosolid.WithRuntimeFactory(func(gosolid.RuntimeConfig) (gosolid.Runtime, error) { return failingRuntime{render}, nil }),
	)
	if rec := serve(t, app, http.MethodGet, "/a"); rec.Code != http.StatusInternalServerError {
		t.Fatalf("/a = %d", rec.Code)
	}
	if !strings.Contains(logs.String(), "hint=") || !strings.Contains(logs.String(), "clientOnly()") {
		t.Errorf("render failure log has no hint: %s", logs.String())
	}

}

func TestDevServerReadyPing(t *testing.T) {
	ready := make(chan struct{})
	mv := &mockVite{rev: 1, ready: ready}
	vite := httptest.NewServer(mv)
	defer vite.Close()

	// New leaves the ping to the caller, who knows when the listener is
	// bound, so Vite hears about each start once and never too early.
	app := mustNew(t, gosolid.WithDevProxy(vite.URL))
	select {
	case <-ready:
		t.Fatal("New posted /__gosolid/server-ready before the server was listening")
	case <-time.After(200 * time.Millisecond):
	}
	if err := app.NotifyDevServerReady(t.Context()); err != nil {
		t.Errorf("NotifyDevServerReady: %v", err)
	}
	select {
	case <-ready:
	case <-time.After(5 * time.Second):
		t.Fatal("no POST /__gosolid/server-ready after NotifyDevServerReady")
	}
	if err := mustNew(t).NotifyDevServerReady(t.Context()); err != nil {
		t.Errorf("without dev proxy: %v", err)
	}

	// A dev server that isn't up yet doesn't block New.
	start := time.Now()
	mustNew(t, gosolid.WithDevProxy("http://127.0.0.1:1"))
	if d := time.Since(start); d > time.Second {
		t.Errorf("New took %v with the dev server down", d)
	}
}

func TestRuntimeFactoryNotCalledInDev(t *testing.T) {
	fn, built := factory()
	// A fresh checkout: dist/ has nothing but .gitkeep.
	dist := fstest.MapFS{"dist/.gitkeep": {}}
	app := mustNew(t, gosolid.WithDist(dist), gosolid.WithDevProxy("http://127.0.0.1:1"), gosolid.WithRuntimeFactory(fn))
	if len(*built) != 0 {
		t.Errorf("factory ran %d times in New with a dev proxy", len(*built))
	}
	if err := app.Close(); err != nil {
		t.Error(err)
	}
}

func TestHandlerDevProxy(t *testing.T) {
	vite := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, "vite:"+r.URL.Path)
	}))
	defer vite.Close()

	srv := httptest.NewServer(mustNew(t, gosolid.WithDevProxy(vite.URL)))
	defer srv.Close()

	req, err := http.NewRequestWithContext(context.Background(), http.MethodGet, srv.URL+"/_client/src/app.tsx", http.NoBody)
	if err != nil {
		t.Fatal(err)
	}
	resp, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	if string(body) != "vite:/_client/src/app.tsx" {
		t.Errorf("proxied body = %q", body)
	}
}

func TestDevRenderErrorPage(t *testing.T) {
	var log strings.Builder
	devSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == gosolid.DevRoutesPath {
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, ssrRoutes)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	t.Cleanup(devSrv.Close)
	rec := serve(t, newErrApp(t, &log, gosolid.WithDevProxy(devSrv.URL)), http.MethodGet, "/plain?q=<x>")
	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d", rec.Code)
	}
	if ct := rec.Header().Get("Content-Type"); ct != "text/html; charset=utf-8" {
		t.Errorf("Content-Type = %q", ct)
	}
	body := rec.Body.String()
	for _, want := range []string{
		"<!doctype html>",
		`import { ErrorOverlay, createHotContext } from "/@vite/client";`,
		gosolid.DevSourceChangedEvent,
		"Route <code>plain</code>",
		"quickjs: Error: bad &lt;script&gt;alert(1)&lt;/script&gt; &amp; &#34;quote&#34;",
		"at Page (/app/src/routes/page.tsx:3:9)",
		// The URL's query is escaped too.
		"/plain?q=&lt;x&gt;",
		// In the module script the error is JSON with no raw markup.
		`"message":"quickjs: Error: bad \u003cscript\u003ealert(1)\u003c/script\u003e \u0026 \"quote\""`,
		`"id":"plain"`,
		`"plugin":"gosolid:ssr"`,
	} {
		if !strings.Contains(body, want) {
			t.Errorf("body misses %q:\n%s", want, body)
		}
	}
	if strings.Contains(body, "<script>alert(1)") || strings.Contains(body, "<x>") {
		t.Errorf("body has unescaped input:\n%s", body)
	}
	if !strings.Contains(log.String(), "render failed") {
		t.Errorf("server log misses the error: %s", log.String())
	}
}

// The page and the log show paths from the app root. Only Vite's overlay,
// which can't link those, gets absolute ones.
func TestDevRenderErrorOverlayStack(t *testing.T) {
	const shown, absolute = "at render (src/routes/page.tsx:10:2)", "at render (/work/app/src/routes/page.tsx:10:2)"
	for _, tt := range []struct{ name, frame, overlay, want string }{
		{"absolute paths", shown, absolute, absolute},
		{"a dev server without them", shown, "", shown},
	} {
		t.Run(tt.name, func(t *testing.T) {
			devSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.Path {
				case gosolid.DevRoutesPath:
					_, _ = io.WriteString(w, ssrRoutes)
				case gosolid.DevSymbolicatePath:
					out := map[string]string{"stack": "quickjs: Error: bad\n    " + tt.frame}
					if tt.overlay != "" {
						out["overlay"] = "quickjs: Error: bad\n    " + tt.overlay
					}
					_ = json.NewEncoder(w).Encode(out)
				default:
					w.WriteHeader(http.StatusNoContent)
				}
			}))
			defer devSrv.Close()
			var log strings.Builder
			body := serve(t, newErrApp(t, &log, gosolid.WithDevProxy(devSrv.URL)), http.MethodGet, "/plain").Body.String()
			page, script, ok := strings.Cut(body, "<script")
			if !ok {
				t.Fatalf("no script:\n%s", body)
			}
			if !strings.Contains(page, tt.frame) || strings.Contains(page, "/work/app") {
				t.Errorf("page shows the wrong paths:\n%s", page)
			}
			if !strings.Contains(script, `"stack":"    `+tt.want+`"`) {
				t.Errorf("overlay misses %q:\n%s", tt.want, script)
			}
			if !strings.Contains(log.String(), tt.frame) || strings.Contains(log.String(), "/work/app") {
				t.Errorf("log shows the wrong paths: %s", log.String())
			}
		})
	}
}

func TestDevBuildID(t *testing.T) {
	if got := mustNew(t, gosolid.WithDist(distFS("a")), gosolid.WithDevProxy("http://127.0.0.1:1")).BuildID(); got != gosolid.DevBuildID {
		t.Errorf("dev: BuildID = %q, want %q", got, gosolid.DevBuildID)
	}
}
