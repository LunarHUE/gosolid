//go:build gosolid_dev

package gosolid

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strings"
	"sync"
	"time"
)

// devProxyPrefixes are the paths Vite always serves to the browser in dev.
// The app's modules in other folders are found by devServer.servesModule.
var devProxyPrefixes = []string{"/@vite/", "/@fs/", "/@id/", "/src/", "/node_modules/", ClientPrefix}

const (
	// devOpenInEditorPath is where Vite's error overlay asks for a file to be
	// opened in the editor. The App forwards it only if Vite claims it at
	// devServesPath: gosolid-vite 0.3.4 and older send it back to Go.
	devOpenInEditorPath = "/__open-in-editor"
	// devServesPath answers 204 when Vite serves the file at the url query
	// parameter as a module or answers devOpenInEditorPath there, and
	// anything else when the path is the App's.
	// The public query parameter asks instead whether public/ has a file.
	devServesPath = DevInternalPrefix + "serves"
	// devPublicPath and a path answer the file at that path in public/.
	devPublicPath = DevInternalPrefix + "public"
	// Vite answers devServesPath from memory. The limit only matters when
	// it is down or stuck, and the App then handles the request itself.
	devServesTimeout = 5 * time.Second

	// A cold ssr.js build on a large app can take several seconds.
	devFetchTimeout = 30 * time.Second
	devMaxBody      = 64 << 20
)

// WithDevProxy turns on dev mode against a Vite dev server such as
// "http://127.0.0.1:5173". An empty string leaves it off, so
// WithDevProxy(os.Getenv("GOSOLID_DEV")) works in production too.
//
// In dev mode the App forwards Vite's client paths (/@vite/, /@fs/, /@id/,
// /src/, /node_modules/, /_client/), its /__open-in-editor endpoint if the
// plugin claims it, any other file of the app that the browser imports, and Vite's HMR WebSocket
// to the dev server. Files in the app's public/ directory come from there
// too, once the App's redirects, proxies and rewrites have run. Before each page render or /_data request
// it refetches the route manifest from /__gosolid/routes.json, so route and
// SSR edits apply without restarting Go. With [WithRuntimeFactory], a page render then
// uses a Runtime built from /__gosolid/ssr.js?route=<id> for just the
// routes it shows, plus the not-found route. Each set of routes gets its
// own Runtime the first time it renders after a change, so an edit costs
// one small bundle, not the whole app. Once the server is listening, call
// [App.NotifyDevServerReady] so open tabs pick up the restart.
// The build [WithDist] sets is ignored, since it may be stale or missing.
//
// A render that fails in dev mode answers 500 with an HTML page that shows
// the error, its stack and the route, and loads Vite's client to draw its
// error overlay and reload on [DevSourceChangedEvent]. Without a dev proxy
// the body is only the status text, and the error goes to the log.
//
// [New] fails if the URL is not an absolute http or https URL with a host,
// or if the host is not a loopback address such as localhost, 127.0.0.1
// or [::1]: the dev server can read local files through /@fs/, so it must
// never be reachable from another machine.
//
// Dev mode exists only in binaries built with -tags gosolid_dev, which
// the gosolid() Vite plugin passes to go build. Without the tag the proxy,
// the routes.json and ssr.js fetcher and the /@fs/ forwarder are not
// compiled in, and a non-empty URL makes [New] fail.
func WithDevProxy(rawURL string) Option {
	return func(a *App) {
		if rawURL == "" {
			a.dev = nil
			return
		}
		u, err := url.Parse(rawURL)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
			a.fail(fmt.Errorf("gosolid[GS808]: WithDevProxy: want an http(s) URL, got %q", rawURL))
			return
		}
		if !isLoopbackHost(u.Hostname()) {
			a.fail(fmt.Errorf("gosolid[GS819]: WithDevProxy: %q is not a loopback host; the dev server can read local files, so point it at localhost, 127.0.0.1 or [::1]", u.Host))
			return
		}
		a.dev = &devServer{target: u}
	}
}

// devServer is the App's view of the Vite dev server.
type devServer struct {
	target  *url.URL
	factory RuntimeFactory
	proxy   *httputil.ReverseProxy
	client  *http.Client
	app     *App

	mu       sync.Mutex
	inflight chan struct{} // closed when the running sync finishes
	etag     string        // ETag of the last routes.json taken
	routes   []byte        // body of the last routes.json taken
	ssrRev   string        // revision of the SSR bundle in use
	lastErr  string        // last sync error logged, to avoid repeats

	rts devRuntimes // with a factory, a Runtime per set of routes
}

// start finishes setup once every option has run.
func (d *devServer) start(a *App) {
	d.app = a
	d.factory = a.factory
	d.client = &http.Client{Timeout: devFetchTimeout}
	d.proxy = &httputil.ReverseProxy{
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.SetURL(d.target)
			pr.SetXForwarded()
			// Vite never needs the app's session. Keep the browser's
			// credentials away from /@fs/ and the other dev endpoints.
			pr.Out.Header.Del("Cookie")
			pr.Out.Header.Del("Authorization")
		},
		ModifyResponse: func(resp *http.Response) error {
			// Vite calls archive.tar.gz in public/ an encoded archive.tar,
			// and the browser would unpack it.
			p := resp.Request.URL.Path
			if !strings.HasPrefix(p, devPublicPath+"/") {
				return nil
			}
			if isCompressed(p) {
				resp.Header.Del("Content-Encoding")
				resp.Header.Set("Content-Type", cmp.Or(contentType(p), "application/octet-stream"))
			}
			// The plugin sends a file Vite can't find, such as h#q.css,
			// without a type.
			if ctype := contentType(p); ctype != "" && resp.StatusCode == http.StatusOK && resp.Header.Get("Content-Type") == "" {
				resp.Header.Set("Content-Type", ctype)
			}
			return nil
		},
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			a.logger.WarnContext(r.Context(), "gosolid: dev proxy", "path", r.URL.Path, "err", err)
			http.Error(w, "gosolid[GS809]: dev server unreachable", http.StatusBadGateway)
		},
	}
}

// serveProxy forwards r to the Vite dev server.
func (d *devServer) serveProxy(w http.ResponseWriter, r *http.Request) {
	d.proxy.ServeHTTP(w, r)
}

func isLoopbackHost(host string) bool {
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

// proxies reports whether r belongs to the Vite dev server: one of Vite's
// client paths, its open-in-editor endpoint, a module of the app outside
// them, or Vite's HMR WebSocket.
func (d *devServer) proxies(r *http.Request) bool {
	if r.URL.Path == devOpenInEditorPath && d.serves(r.Context(), "url", devOpenInEditorPath) {
		return true
	}
	for _, p := range devProxyPrefixes {
		if strings.HasPrefix(r.URL.Path, p) {
			return true
		}
	}
	if !strings.EqualFold(r.Header.Get("Upgrade"), "websocket") {
		return d.servesModule(r)
	}
	proto := r.Header.Get("Sec-WebSocket-Protocol")
	return strings.Contains(proto, "vite-hmr") || strings.Contains(proto, "vite-ping")
}

// servesModule asks Vite whether r is for a file of the app that it serves as
// a module, such as /lib/helper.ts or /routes/page.tsx. Only Vite knows which
// files the app imports. To keep pages, /_data and most API calls from
// waiting on an answer, it asks only about paths that end in a file name with
// an extension and aren't opened as a page.
func (d *devServer) servesModule(r *http.Request) bool {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		return false
	}
	name := r.URL.Path[strings.LastIndexByte(r.URL.Path, '/')+1:]
	if !strings.Contains(name, ".") ||
		r.Header.Get("Sec-Fetch-Dest") == "document" || r.Header.Get("Sec-Fetch-Mode") == "navigate" {
		return false
	}
	return d.serves(r.Context(), "url", r.URL.RequestURI())
}

// serves asks Vite's devServesPath about value, a path.
func (d *devServer) serves(ctx context.Context, param, value string) bool {
	ctx, cancel := context.WithTimeout(ctx, devServesTimeout)
	defer cancel()
	_, status, _, err := d.get(ctx, devServesPath+"?"+param+"="+url.QueryEscape(value), "")
	return err == nil && status == http.StatusNoContent
}

// servePublic serves r from the app's public/ directory through Vite, and
// reports whether it did. It runs where a build's root files are served, after
// the App's redirects, proxies and rewrites, and leaves out the same files
// (see rootFiles).
func (d *devServer) servePublic(w http.ResponseWriter, r *http.Request) bool {
	p := r.URL.Path
	if (r.Method != http.MethodGet && r.Method != http.MethodHead) || strings.HasSuffix(p, "/") ||
		p == "/index.html" || strings.HasPrefix(p, "/assets/") || hasDotSegment(p) {
		return false
	}
	esc := r.URL.EscapedPath()
	if !d.serves(r.Context(), "public", esc) {
		return false
	}
	if isCompressed(p) && d.serves(r.Context(), "public", esc[:strings.LastIndexByte(esc, '.')]) {
		return false
	}
	// A route added since the last render still wins over the file.
	d.app.devSync(r.Context())
	if !d.app.matcher().yieldsToFile(p) {
		return false
	}
	traceFrom(r.Context()).claim(KindAsset, "")
	out := r.Clone(r.Context())
	out.URL.Path = devPublicPath + p
	if r.URL.RawPath != "" {
		out.URL.RawPath = devPublicPath + r.URL.RawPath
	}
	// A build ignores the query, and Vite would read one such as ?url.
	out.URL.RawQuery = ""
	if out.Header.Get("Accept-Encoding") == "" {
		// Go's client would ask for gzip and unpack a .gz file.
		out.Header.Set("Accept-Encoding", "identity")
	}
	d.serveProxy(w, out)
	return true
}

// NotifyDevServerReady posts to the dev server's /__gosolid/server-ready so
// it can tell open tabs the Go server restarted. Call it once the listener
// is bound, after [net.Listen] and before [http.Server.Serve]: the tabs
// refetch right away, and a server that isn't listening yet would refuse
// them. [New] doesn't call it, so each start signals exactly once. Without a
// dev proxy it does nothing and returns nil.
func (a *App) NotifyDevServerReady(ctx context.Context) error {
	d := a.dev
	if d == nil {
		return nil
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, d.url(DevServerReadyPath), http.NoBody)
	if err != nil {
		return err
	}
	resp, err := d.client.Do(req)
	if err != nil {
		return err
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4<<10))
	_ = resp.Body.Close()
	if resp.StatusCode >= 300 {
		return fmt.Errorf("gosolid[GS810]: %s: %s", DevServerReadyPath, resp.Status)
	}
	return nil
}

func (d *devServer) url(path string) string {
	return strings.TrimSuffix(d.target.String(), "/") + path
}

// symbolicatedError is a runtime error whose JS frames name source files.
type symbolicatedError struct {
	orig    error
	msg     string // with paths from the app root
	overlay string // msg with absolute paths, or "" when Vite sent none
}

func (e *symbolicatedError) Error() string { return e.msg }
func (e *symbolicatedError) Unwrap() error { return e.orig }

// symbolicateError asks Vite's /__gosolid/symbolicate endpoint to rewrite
// `ssr.js:L:C` frames in err to source file locations. Failures fall back to
// err unchanged so error reporting never stalls.
func (a *App) symbolicateError(ctx context.Context, err error, routeIDs []string) error {
	d := a.dev
	if d == nil || err == nil {
		return err
	}
	raw := err.Error()
	if _, done := errors.AsType[*symbolicatedError](err); done || !strings.Contains(raw, "ssr.js:") {
		return err
	}
	payload, mErr := json.Marshal(struct {
		Stack  string   `json:"stack"`
		Routes []string `json:"routes,omitempty"`
	}{Stack: raw, Routes: routeIDs})
	if mErr != nil {
		return err
	}
	sctx, cancel := context.WithTimeout(ctx, 500*time.Millisecond)
	defer cancel()
	req, rErr := http.NewRequestWithContext(sctx, http.MethodPost, d.url(DevSymbolicatePath), bytes.NewReader(payload))
	if rErr != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, doErr := d.client.Do(req)
	if doErr != nil {
		return err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4<<10))
		return err
	}
	body, readErr := io.ReadAll(io.LimitReader(resp.Body, 128<<10))
	if readErr != nil {
		return err
	}
	var out struct {
		Stack   string `json:"stack"`
		Overlay string `json:"overlay"`
	}
	if json.Unmarshal(body, &out) != nil || out.Stack == "" || out.Stack == raw {
		return err
	}
	return &symbolicatedError{orig: err, msg: out.Stack, overlay: out.Overlay}
}

// timedDevSync runs devSync and records how long it took as the request's
// Compile time.
func (a *App) timedDevSync(ctx context.Context, t *requestTrace) {
	if a.dev == nil {
		return
	}
	start := time.Now()
	a.devSync(ctx)
	d := time.Since(start)
	t.update(func(ev *RequestEvent) { ev.Compile = d })
}

// devSync brings the route manifest up to date with the dev server, and
// when a factory is set retires the Runtimes of an older SSR revision.
// Requests that arrive while a sync runs wait for it instead of starting
// their own. Failures are logged and leave the current manifest and
// Runtimes in place. Without a dev proxy it does nothing.
func (a *App) devSync(ctx context.Context) {
	d := a.dev
	if d == nil {
		return
	}
	d.mu.Lock()
	if ch := d.inflight; ch != nil {
		d.mu.Unlock()
		select {
		case <-ch:
		case <-ctx.Done():
		}
		return
	}
	ch := make(chan struct{})
	d.inflight = ch
	d.mu.Unlock()

	// One client hanging up shouldn't cancel a sync others wait on. The
	// client bounds the fetch.
	sctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), devFetchTimeout)
	err := d.sync(sctx)
	cancel()

	d.mu.Lock()
	d.inflight = nil
	msg := ""
	if err != nil {
		msg = err.Error()
	}
	logIt := msg != "" && msg != d.lastErr
	d.lastErr = msg
	d.mu.Unlock()
	close(ch)
	if logIt {
		a.logger.WarnContext(ctx, "gosolid: dev reload failed", "err", err)
	}
}

// sync runs with d.inflight set, so only one runs at a time and it may
// read and write the fields after inflight without d.mu.
func (d *devServer) sync(ctx context.Context) error {
	body, status, hdr, err := d.get(ctx, DevRoutesPath, d.etag)
	if err != nil {
		return err
	}
	switch status {
	case http.StatusNotModified:
	case http.StatusOK:
		if !bytes.Equal(body, d.routes) {
			mx, err := parseMatcher(body)
			if err != nil {
				return err
			}
			d.app.routes.Store(mx)
			d.routes = body
		}
		d.etag = hdr.Get("ETag")
	default:
		return fmt.Errorf("%s: status %d", DevRoutesPath, status)
	}

	if d.factory == nil {
		return nil
	}
	// A 304 may leave the revision out; that means unchanged too.
	if rev := hdr.Get(HeaderSSRRev); rev != "" && rev != d.ssrRev {
		d.ssrRev = rev
		d.advance(rev)
	}
	return nil
}

// get fetches path from the dev server, sending If-None-Match when etag is
// set, and returns the body of a 200, or the first 4 KiB of any other.
func (d *devServer) get(ctx context.Context, path, etag string) ([]byte, int, http.Header, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, d.url(path), http.NoBody)
	if err != nil {
		return nil, 0, nil, err
	}
	if etag != "" {
		req.Header.Set("If-None-Match", etag)
	}
	resp, err := d.client.Do(req)
	if err != nil {
		return nil, 0, nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<10))
		return b, resp.StatusCode, resp.Header, nil
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, devMaxBody+1))
	if err != nil {
		return nil, 0, nil, fmt.Errorf("%s: %w", path, err)
	}
	if len(b) > devMaxBody {
		return nil, 0, nil, fmt.Errorf("%s: larger than %d bytes", path, devMaxBody)
	}
	return b, resp.StatusCode, resp.Header, nil
}
