package gosolid

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strings"
	"sync"
	"time"
)

// Dev server protocol. The Vite plugin serves these under the dev proxy
// URL. The App fetches them itself and never forwards a browser to them.
const (
	// DevInternalPrefix is the path prefix of the Vite plugin's endpoints
	// for the Go server. [App.ServeHTTP] answers 404 for it.
	DevInternalPrefix = "/__gosolid/"
	// DevRoutesPath serves the live route manifest. It should answer a
	// matching If-None-Match with 304, and its ETag should change whenever
	// either the routes or the SSR bundle changes.
	DevRoutesPath = DevInternalPrefix + "routes.json"
	// DevSSRPath serves the live SSR bundle.
	DevSSRPath = DevInternalPrefix + "ssr.js"
	// DevServerReadyPath takes a POST when the Go server starts, so Vite
	// can tell open tabs to refetch their data.
	DevServerReadyPath = DevInternalPrefix + "server-ready"
	// HeaderSSRRev carries the SSR bundle's revision on DevRoutesPath
	// responses. A new value makes the App fetch DevSSRPath.
	HeaderSSRRev = "X-GoSolid-SSR-Rev"
)

// devProxyPrefixes are the paths Vite serves to the browser in dev.
var devProxyPrefixes = []string{"/@vite/", "/@fs/", "/@id/", "/src/", "/node_modules/", ClientPrefix}

const (
	// A cold ssr.js build on a large app can take several seconds.
	devFetchTimeout = 30 * time.Second
	devPingTimeout  = 2 * time.Second
	devMaxBody      = 64 << 20
)

// WithDevProxy turns on dev mode against a Vite dev server such as
// "http://127.0.0.1:5173". An empty string leaves it off, so
// WithDevProxy(os.Getenv("GOSOLID_DEV")) works in production too.
//
// In dev mode the App forwards Vite's client paths (/@vite/, /@fs/, /@id/,
// /src/, /node_modules/, /_client/) and Vite's HMR WebSocket to the dev
// server. Before each page render or /_data request it refetches the
// route manifest from /__gosolid/routes.json, and with
// [WithRuntimeFactory] also the SSR bundle, so route and SSR edits apply
// without restarting Go. [New] also posts to /__gosolid/server-ready once.
// The build [WithDist] sets is ignored, since it may be stale or missing.
//
// A render that fails in dev mode answers 500 with an HTML page that shows
// the error, its stack and the route, and loads Vite's client to draw its
// error overlay and reload on [DevSourceChangedEvent]. Without a dev proxy
// the body is only the status text, and the error goes to the log.
//
// [New] fails if the URL is not an absolute http or https URL with a host,
// and logs a warning when the host is not a loopback address, since the
// dev server can read local files through /@fs/.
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
		a.dev = &devServer{target: u}
	}
}

// SSRReadyMessage is the message of the record dev mode logs each time it
// builds a Runtime from a new SSR bundle, with the route count and the
// build time in milliseconds as "routes" and "ms".
const SSRReadyMessage = "ssr ready"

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
	builtRT  bool          // whether the factory has built a runtime
	lastErr  string        // last sync error logged, to avoid repeats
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
		},
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			a.logger.WarnContext(r.Context(), "gosolid: dev proxy", "path", r.URL.Path, "err", err)
			http.Error(w, "gosolid[GS809]: dev server unreachable", http.StatusBadGateway)
		},
	}
	if !isLoopbackHost(d.target.Hostname()) {
		a.logger.Warn("gosolid: dev proxy host is not loopback; the dev server can read local files", "url", d.target.String())
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), devPingTimeout)
		defer cancel()
		_ = a.NotifyDevServerReady(ctx)
	}()
}

func isLoopbackHost(host string) bool {
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

// proxies reports whether r belongs to the Vite dev server: one of Vite's
// client paths, or Vite's HMR WebSocket.
func (*devServer) proxies(r *http.Request) bool {
	for _, p := range devProxyPrefixes {
		if strings.HasPrefix(r.URL.Path, p) {
			return true
		}
	}
	if !strings.EqualFold(r.Header.Get("Upgrade"), "websocket") {
		return false
	}
	proto := r.Header.Get("Sec-WebSocket-Protocol")
	return strings.Contains(proto, "vite-hmr") || strings.Contains(proto, "vite-ping")
}

// NotifyDevServerReady posts to the dev server's /__gosolid/server-ready so
// it can tell open tabs the Go server restarted. [New] already does this
// once in the background, so call it only to signal again. Without a dev
// proxy it does nothing and returns nil.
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

// devSync brings the route manifest, and the runtime when a factory is set,
// up to date with the dev server. Requests that arrive while a sync runs
// wait for it instead of starting their own. Failures are logged and leave
// the current manifest and runtime in place. Without a dev proxy it does
// nothing.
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
	// client bounds each fetch, and a sync makes at most two.
	sctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*devFetchTimeout)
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
			m, err := ParseRouteManifest(body)
			if err != nil {
				return err
			}
			mx, err := NewMatcher(*m)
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
	rev := hdr.Get(HeaderSSRRev)
	if d.builtRT && (rev == "" || rev == d.ssrRev) {
		return nil
	}
	bundle, status, _, err := d.get(ctx, DevSSRPath, "")
	if err != nil {
		return err
	}
	if status != http.StatusOK {
		return fmt.Errorf("%s: status %d", DevSSRPath, status)
	}
	start := time.Now()
	rt, err := d.factory(RuntimeConfig{Bundle: bundle, Logger: d.app.logger})
	if err != nil {
		// A browser global read while the bundle loads fails here, not in a render.
		if hint := browserGlobalHint(err); hint != "" {
			return fmt.Errorf("%s: build runtime: %w (hint: %s)", DevSSRPath, err, hint)
		}
		return fmt.Errorf("%s: build runtime: %w", DevSSRPath, err)
	}
	if rt == nil {
		return fmt.Errorf("%s: the runtime factory returned no runtime", DevSSRPath)
	}
	d.app.swapRuntime(rt)
	routes := 0
	if mx := d.app.matcher(); mx != nil {
		routes = mx.routeCount()
	}
	d.app.logger.LogAttrs(ctx, slog.LevelInfo, SSRReadyMessage, slog.Int("routes", routes), slog.Float64("ms", ms(time.Since(start))))
	d.ssrRev = rev
	d.builtRT = true
	return nil
}

// get fetches path from the dev server, sending If-None-Match when etag is
// set, and returns the body of a 200.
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
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4<<10))
		return nil, resp.StatusCode, resp.Header, nil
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
