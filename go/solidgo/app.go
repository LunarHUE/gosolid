package solidgo

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"net/http"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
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
	webFS   fs.FS
	buildID string
	limits  Limits
	logger  *slog.Logger
	// loggerSet records a WithLogger, so dev mode keeps the app's logger.
	loggerSet bool
	mux       *http.ServeMux
	assets    assetCache
	// rootFiles holds the URL paths of the static files the site root
	// serves from the client directory. New fills it and nothing changes it.
	rootFiles map[string]bool

	// routes holds the active *Matcher, nil without a routes.json. The dev
	// reloader swaps it.
	routes atomic.Pointer[Matcher]
	// rt holds the active Runtime. The dev reloader swaps it.
	rt atomic.Pointer[runtimeSlot]
	// dev is non-nil when a dev proxy is set.
	dev        *devServer
	devFactory func([]byte) (Runtime, error)

	mu          sync.RWMutex
	caps        map[string]capEntry
	middlewares map[string]mwEntry
	clientMeta  map[string]bool
	resolve     func(*http.Request) []ViewRequest

	observers  []func(context.Context, RequestEvent)
	requestLog *bool
}

// Option configures an [App].
type Option func(*App)

// WithBuildID sets the ID sent in the X-Build-ID header.
func WithBuildID(id string) Option {
	return func(a *App) { a.buildID = id }
}

// WithRuntime sets the engine that renders pages. Without one, page
// requests get 503 Service Unavailable. The App never closes it.
func WithRuntime(rt Runtime) Option {
	return func(a *App) { a.rt.Store(&runtimeSlot{rt: rt}) }
}

// WithLogger sets the logger for errors the client never sees, such as a
// failed render, and for the request log (see [WithRequestLog]). The
// default is [slog.Default], except in dev mode when stderr is a terminal
// or SOLIDGO_LOG_FORMAT=json, where it is a [NewDevHandler] on stderr. A
// nil logger keeps the default.
//
// The App writes nothing but slog records, so a production logger such as
// slog.NewJSONHandler(os.Stdout, nil) gets single-line records with no
// ANSI escapes.
func WithLogger(l *slog.Logger) Option {
	return func(a *App) {
		if l != nil {
			a.logger = l
			a.loggerSet = true
		}
	}
}

// RoutesFile is the route manifest [New] reads from the root of webFS.
const RoutesFile = "routes.json"

// New returns an App serving client assets from the "client" directory of
// webFS, under /_client/ and, for files outside assets/ such as a favicon
// that Vite copied from public/, at the site root. webFS may be nil when a dev proxy serves the assets. When webFS has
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
	if a.dev != nil && !a.loggerSet {
		if l := defaultDevLogger(); l != nil {
			a.logger = l
		}
	}
	if webFS != nil {
		m, err := loadMatcher(webFS)
		if err != nil {
			panic(fmt.Sprintf("solidgo: %v", err))
		}
		a.routes.Store(m)
		a.rootFiles = rootFiles(webFS, m)
	}
	a.mux = http.NewServeMux()
	a.mux.HandleFunc(ClientPrefix, a.serveAsset)
	a.mux.HandleFunc(DataPath, a.serveData)
	a.mux.HandleFunc("/", a.serveRoot)
	if a.dev != nil {
		a.dev.start(a)
	}
	return a
}

// matcher returns the active route matcher, nil when the app has no
// routes.json.
func (a *App) matcher() *Matcher { return a.routes.Load() }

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
//   - /__solidgo/...: always 404. Those paths belong to the Vite dev
//     server, and the App only fetches them itself.
//   - with a dev proxy (see [WithDevProxy]): Vite's client modules, HMR
//     WebSocket and /_client/ assets, forwarded to Vite
//   - /_client/... from webFS's "client" directory, with a strong ETag per
//     encoding: a pre-compressed .br or .gz sibling, or gzip made on the
//     fly, when Accept-Encoding allows it
//   - GET or HEAD of a file in the "client" directory outside assets/, such
//     as /favicon.ico or /robots.txt, the same way. A file never hides a
//     route without params at the same path.
//   - /_data?path=...: the route's data as an NDJSON stream (see
//     [DataStreamFrame]), after the route's middleware chain lets it
//     through
//   - every other GET or HEAD: rendered by the Runtime, after each view's
//     middleware chain (see [App.RunMiddlewareChain]) lets it through. A
//     redirect stop answers 302, a status stop its code, and any other
//     chain error 500, all without calling the Runtime. A page no route
//     matches gets 404 and the not-found route, if there is one.
func (a *App) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if !a.guardIngress(w, r) {
		return
	}
	if strings.HasPrefix(r.URL.Path, DevInternalPrefix) {
		http.NotFound(w, r)
		return
	}
	if a.dev != nil && a.dev.proxies(r) {
		a.dev.proxy.ServeHTTP(w, r)
		return
	}
	if a.buildID != "" {
		w.Header().Set(HeaderBuildID, a.buildID)
	}
	if a.tracing() && traceFrom(r.Context()) == nil {
		t, tw, tr := a.beginTrace(w, r)
		defer a.endTrace(t, tw, tr)
		w, r = tw, tr
	}
	a.mux.ServeHTTP(w, r)
}

func writeJSONError(w http.ResponseWriter, status int, code string) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]string{"error": code})
}
