package solidgo

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"net/http"
	"net/http/httputil"
	"net/url"
	"slices"
	"strings"
	"sync"
)

// Paths the handler reserves.
const (
	ClientPrefix = "/_client/"
	DataPath     = "/_data"
)

// HeaderBuildID carries the build ID so the client can detect version skew.
const HeaderBuildID = "X-Build-ID"

// App holds an app's registered loaders, capabilities and middlewares and
// serves them over HTTP. Create one with [New]. *App is an [http.Handler],
// so mount it with mux.Handle("/", app). Register everything before serving;
// registration after that is safe but racy in meaning.
type App struct {
	webFS    fs.FS
	buildID  string
	devProxy *url.URL
	runtime  Runtime
	limits   Limits
	logger   *slog.Logger
	mux      *http.ServeMux
	matcher  *Matcher

	mu          sync.RWMutex
	caps        map[string]capEntry
	middlewares map[string]mwEntry
	clientMeta  map[string]bool
	resolve     func(*http.Request) []ViewRequest
}

// Option configures an [App].
type Option func(*App)

// WithBuildID sets the ID sent in the X-Build-ID header.
func WithBuildID(id string) Option {
	return func(a *App) { a.buildID = id }
}

// WithDevProxy sends /_client/ requests (assets, Vite HMR) to a dev server
// such as "http://localhost:5173". An empty string turns the proxy off, so
// WithDevProxy(os.Getenv("SOLIDGO_DEV")) works in production too.
// [New] panics if the URL is not an absolute http or https URL.
func WithDevProxy(rawURL string) Option {
	return func(a *App) {
		if rawURL == "" {
			a.devProxy = nil
			return
		}
		u, err := url.Parse(rawURL)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
			panic(fmt.Sprintf("solidgo: WithDevProxy: want an http(s) URL, got %q", rawURL))
		}
		a.devProxy = u
	}
}

// WithRuntime sets the engine that renders pages. Without one, page
// requests get 503 Service Unavailable.
func WithRuntime(rt Runtime) Option {
	return func(a *App) { a.runtime = rt }
}

// WithLogger sets the logger for errors the client never sees, such as a
// failed render. The default is [slog.Default]. A nil logger keeps it.
func WithLogger(l *slog.Logger) Option {
	return func(a *App) {
		if l != nil {
			a.logger = l
		}
	}
}

// RoutesFile is the route manifest [New] reads from the root of webFS.
const RoutesFile = "routes.json"

// New returns an App serving client assets from the "client" directory of
// webFS. webFS may be nil when a dev proxy serves the assets. When webFS has
// a routes.json at its root, New compiles it with [NewMatcher] and panics if
// it can't be read or is invalid, since the app can't route without it.
func New(webFS fs.FS, opts ...Option) *App {
	a := &App{
		webFS:       webFS,
		limits:      DefaultLimits(),
		logger:      slog.Default(),
		caps:        map[string]capEntry{},
		middlewares: map[string]mwEntry{},
		clientMeta:  map[string]bool{},
	}
	for _, opt := range opts {
		opt(a)
	}
	if webFS != nil {
		m, err := loadMatcher(webFS)
		if err != nil {
			panic(fmt.Sprintf("solidgo: %v", err))
		}
		a.matcher = m
	}
	a.mux = http.NewServeMux()
	a.mux.Handle(ClientPrefix, a.clientHandler())
	a.mux.HandleFunc(DataPath, a.serveData)
	a.mux.HandleFunc("/", a.serveRender)
	return a
}

// BuildID returns the configured build ID.
func (a *App) BuildID() string { return a.buildID }

// ResolveViews sets the function that splits a request into router views,
// e.g. a background page plus a peek drawer read from ?p=. Without it every
// request renders a single "page" view of the request path.
func (a *App) ResolveViews(fn func(*http.Request) []ViewRequest) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.resolve = fn
}

// Views returns the views for r, unchecked. A view's Path is an escaped URL
// path, like r.URL.EscapedPath(). The handler checks the views with
// [ValidateViews] before using them.
func (a *App) Views(r *http.Request) []ViewRequest {
	a.mu.RLock()
	fn := a.resolve
	a.mu.RUnlock()
	if fn != nil {
		if views := fn(r); len(views) > 0 {
			return views
		}
	}
	return []ViewRequest{{Name: DefaultView, Path: r.URL.EscapedPath()}}
}

// resolveRequestViews returns the views for r after checking them with
// [ValidateViews]: at most Limits.MaxViewsPerRequest views, each with a safe
// path. Every handler that matches routes goes through here.
func (a *App) resolveRequestViews(r *http.Request) ([]ViewRequest, error) {
	views := a.Views(r)
	if err := ValidateViews(views, a.limits); err != nil {
		return nil, err
	}
	return views, nil
}

// loadMatcher compiles routes.json from the root of webFS. It returns a nil
// Matcher and no error when the file doesn't exist.
func loadMatcher(webFS fs.FS) (*Matcher, error) {
	b, err := fs.ReadFile(webFS, RoutesFile)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("%s: %w", RoutesFile, err)
	}
	m, err := ParseRouteManifest(b)
	if err != nil {
		return nil, err
	}
	return NewMatcher(*m)
}

// Handle registers a loader or capability under name, which routes use in
// cap("name", ...). Handle panics if name is invalid or already registered,
// the same way [http.ServeMux.Handle] does.
func (a *App) Handle(name string, e Endpoint) {
	if e == nil {
		panic(fmt.Sprintf("solidgo: nil endpoint for %q", name))
	}
	if !validName(name) {
		panic(fmt.Sprintf("solidgo: invalid capability name %q", name))
	}
	entry := e.endpoint()
	entry.info.Name = name
	a.mu.Lock()
	defer a.mu.Unlock()
	if _, dup := a.caps[name]; dup {
		panic(fmt.Sprintf("solidgo: capability %q registered twice", name))
	}
	a.caps[name] = entry
}

// Use registers a middleware under name. A middleware runs only for routes
// whose meta has a name key, e.g. meta: {auth: {session: "required"}}, and
// gets that key's value as its rule. Putting the key on a route group's
// layout applies the middleware to the whole group. A meta key with no
// middleware fails the request unless [App.AllowClientMeta] declares it.
//
// Use panics if name is invalid or already registered.
func (a *App) Use(name string, m Interceptor) {
	if m == nil {
		panic(fmt.Sprintf("solidgo: nil middleware for %q", name))
	}
	if !validName(name) {
		panic(fmt.Sprintf("solidgo: invalid middleware name %q", name))
	}
	entry := m.interceptor()
	entry.info.Name = name
	a.mu.Lock()
	defer a.mu.Unlock()
	if _, dup := a.middlewares[name]; dup {
		panic(fmt.Sprintf("solidgo: middleware %q registered twice", name))
	}
	a.middlewares[name] = entry
}

// Capabilities lists registered loaders and capabilities sorted by name.
func (a *App) Capabilities() []CapabilityInfo {
	a.mu.RLock()
	defer a.mu.RUnlock()
	out := make([]CapabilityInfo, 0, len(a.caps))
	for _, e := range a.caps {
		out = append(out, e.info)
	}
	slices.SortFunc(out, func(x, y CapabilityInfo) int { return strings.Compare(x.Name, y.Name) })
	return out
}

// Middlewares lists registered middlewares sorted by name.
func (a *App) Middlewares() []MiddlewareInfo {
	a.mu.RLock()
	defer a.mu.RUnlock()
	out := make([]MiddlewareInfo, 0, len(a.middlewares))
	for _, e := range a.middlewares {
		out = append(out, e.info)
	}
	slices.SortFunc(out, func(x, y MiddlewareInfo) int { return strings.Compare(x.Name, y.Name) })
	return out
}

// Call runs the capability called name. It has the [LoaderFunc] signature.
func (a *App) Call(ctx context.Context, name string, input json.RawMessage) (any, error) {
	a.mu.RLock()
	e, ok := a.caps[name]
	a.mu.RUnlock()
	if !ok {
		return nil, fmt.Errorf("%w: %q", ErrUnknownCapability, name)
	}
	return e.call(ctx, name, input, a.limits)
}

// RunMiddleware runs the middleware called name with a JSON-encoded rule.
// If the middleware lets the request through, RunMiddleware returns ctx
// with the middleware's context value attached, for [Middleware.FromContext]
// to read. Otherwise the error says why: use errors.As with
// [*RedirectError] or [*StatusError] to tell a redirect or status stop from
// a failure.
func (a *App) RunMiddleware(ctx context.Context, name string, r *http.Request, rule json.RawMessage) (context.Context, error) {
	a.mu.RLock()
	e, ok := a.middlewares[name]
	a.mu.RUnlock()
	if !ok {
		return nil, fmt.Errorf("%w: %q", ErrUnknownMiddleware, name)
	}
	v, err := e.run(ctx, name, r, rule, a.limits)
	if err != nil {
		return nil, err
	}
	return context.WithValue(ctx, e.key, v), nil
}

// ServeHTTP serves the app. Before routing, it rejects URLs longer than
// Limits.MaxURLLength (414) and queries with more than
// Limits.MaxQueryParams parameters (400). Then it serves:
//
//   - /_client/... from webFS's "client" directory, or the dev proxy
//   - /_data?path=...: the route's data as an NDJSON stream (see
//     [DataStreamFrame]), after the route's middleware chain lets it
//     through
//   - every other GET or HEAD: rendered by the Runtime, after each view's
//     middleware chain (see [App.RunMiddlewareChain]) lets it through. A
//     redirect stop answers 302, a status stop its code, and any other
//     chain error 500, all without calling the Runtime.
func (a *App) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if !a.guardIngress(w, r) {
		return
	}
	if a.buildID != "" {
		w.Header().Set(HeaderBuildID, a.buildID)
	}
	a.mux.ServeHTTP(w, r)
}

func (a *App) clientHandler() http.Handler {
	if a.devProxy != nil {
		// Keep the /_client/ prefix: Vite is configured with base "/_client/".
		return httputil.NewSingleHostReverseProxy(a.devProxy)
	}
	if a.webFS == nil {
		return http.NotFoundHandler()
	}
	sub, err := fs.Sub(a.webFS, "client")
	if err != nil {
		return http.NotFoundHandler()
	}
	return http.StripPrefix(ClientPrefix, http.FileServerFS(sub))
}

func (a *App) serveRender(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, http.StatusText(http.StatusMethodNotAllowed), http.StatusMethodNotAllowed)
		return
	}
	if a.runtime == nil {
		http.Error(w, "solidgo: no runtime configured", http.StatusServiceUnavailable)
		return
	}
	views, err := a.resolveRequestViews(r)
	if err != nil {
		http.Error(w, http.StatusText(http.StatusBadRequest), http.StatusBadRequest)
		return
	}
	ctx := r.Context()
	var contexts []map[string]any
	if a.matcher != nil {
		// Middleware decides before the runtime wakes: a denied request
		// never reaches Render or a loader.
		ctx, contexts, err = a.runViewChains(r, views)
		if err != nil {
			a.writeChainError(w, r, err)
			return
		}
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	tw := &trackingWriter{ResponseWriter: w}
	req := RenderRequest{URL: r.URL.RequestURI(), BuildID: a.buildID, Views: views, Contexts: contexts}
	err = a.runtime.Render(ctx, req, a.Call, tw)
	if err == nil {
		return
	}
	a.logger.ErrorContext(ctx, "solidgo: render failed", "url", req.URL, "err", err)
	if tw.wrote {
		// Headers and part of the body are out; the status can't change.
		return
	}
	http.Error(w, http.StatusText(http.StatusInternalServerError), http.StatusInternalServerError)
}

// trackingWriter records whether any body bytes went out, so a render error
// can still become a 500 when nothing has been sent.
type trackingWriter struct {
	http.ResponseWriter
	wrote bool
}

func (t *trackingWriter) Write(p []byte) (int, error) {
	if len(p) > 0 {
		t.wrote = true
	}
	return t.ResponseWriter.Write(p)
}

// Flush forwards to the underlying writer when it supports flushing, so
// runtimes can stream chunks.
func (t *trackingWriter) Flush() {
	if f, ok := t.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

// Unwrap lets http.ResponseController reach the underlying writer.
func (t *trackingWriter) Unwrap() http.ResponseWriter { return t.ResponseWriter }

func writeJSONError(w http.ResponseWriter, status int, code string) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]string{"error": code})
}
