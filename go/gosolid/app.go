package gosolid

import (
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"net/http"
	"os"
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
	// dist is what WithDist set. webFS is the build New serves from it,
	// nil in dev mode.
	dist          fs.FS
	webFS         fs.FS
	buildID       string
	buildIDSet    bool
	generateNonce bool
	limits        Limits
	logger        *slog.Logger
	logCfg        *LoggerConfig
	mux           *http.ServeMux
	assets        assetCache
	// rootFiles holds the URL paths of the static files the site root
	// serves from the client directory. New fills it and nothing changes it.
	rootFiles map[string]bool
	// hashedFiles holds the paths under /_client/ that never change.
	hashedFiles map[string]bool
	// errs collects option errors for New to return.
	errs []error

	// routes holds the active *Matcher, nil without a routes.json. The dev
	// reloader swaps it.
	routes atomic.Pointer[Matcher]
	// rt holds the Runtime set with WithRuntime, or built from the build's
	// ssr.js. Dev mode with a factory keeps its own per route (see devRuntimes).
	rt atomic.Pointer[runtimeSlot]
	// factory builds runtimes from an SSR bundle (see WithRuntimeFactory).
	factory RuntimeFactory
	// swapMu guards closed, which Close sets.
	swapMu sync.Mutex
	closed bool
	// dev is non-nil when a dev proxy is set.
	dev *devServer
	// redirects, proxies and rewrites hold the WithRedirect, WithProxy and
	// WithRewrite rules in the order given. Nothing changes them after New.
	redirects []redirectRule
	proxies   []*proxyRule
	rewrites  []rewriteRule
	// trailingSlash is the WithTrailingSlash policy.
	trailingSlash TrailingSlash

	mu          sync.RWMutex
	caps        map[string]capEntry
	middlewares map[string]mwEntry
	clientMeta  map[string]bool
	resolve     func(*http.Request) []ViewRequest

	observers  []func(context.Context, RequestEvent)
	requestLog *bool
}

// Option configures an [App]. An option that gets a bad value makes [New]
// return an error.
type Option func(*App)

// fail records an option error for New to return.
func (a *App) fail(err error) { a.errs = append(a.errs, err) }

// WithBuildID sets the ID sent in the X-Build-ID header and handed to the
// Runtime. Without it, New picks one: [DevBuildID] in dev mode, otherwise
// a hash of the build [WithDist] set, or none without a build.
func WithBuildID(id string) Option {
	return func(a *App) {
		a.buildID = id
		a.buildIDSet = true
	}
}

// WithRuntime sets the engine that renders pages. Without one, or a
// [WithRuntimeFactory], page requests get 503 Service Unavailable. The App
// never closes it.
//
// In dev mode (see [WithDevProxy]) rt never sees page edits, since the App
// can't hand it the dev server's live bundle. An out-of-process runtime keeps
// rendering the bundle its worker started with. Set [WithRuntimeFactory] too,
// in a file built with the gosolid_dev tag, to render edits. In dev mode the
// factory then renders every page, and elsewhere rt does.
func WithRuntime(rt Runtime) Option {
	return func(a *App) { a.rt.Store(&runtimeSlot{rt: rt}) }
}

// RoutesFile is the route manifest [New] reads from the root of the build.
const RoutesFile = "routes.json"

// SSRFile is the server bundle [New] reads from the root of the build when
// a [WithRuntimeFactory] is set.
const SSRFile = "ssr.js"

// WithDist sets the output of vite build that the App serves: routes.json,
// ssr.js and the client directory. fsys may hold them at its root or under
// dist/, so an embed.FS from
//
//	//go:embed all:dist
//	var dist embed.FS
//
// works as it is. In dev mode (see [WithDevProxy]) the App ignores it,
// since the dev server serves the live build, so a dist/ that holds only a
// .gitkeep is fine there.
//
// The App serves the client directory under /_client/ and, for files
// outside assets/ such as a favicon that Vite copied from public/, at the
// site root. [New] compiles routes.json with [NewMatcher] and fails if it
// can't be read or is invalid. A build without routes.json has no routes.
//
// The App never serves a file or folder whose name starts with a dot, so
// public/.well-known/security.txt is a 404. Keep the file at
// public/security.txt and rewrite to it:
//
//	gosolid.WithRewrite("/.well-known/security.txt", "/security.txt")
//
// A handler for the path on an [http.ServeMux] around the App works too.
func WithDist(fsys fs.FS) Option {
	return func(a *App) { a.dist = fsys }
}

// RuntimeConfig is what the App hands a [RuntimeFactory].
type RuntimeConfig struct {
	// Bundle is the SSR bundle: ssr.js from the build, or in dev mode the
	// live bundle the dev server serves.
	Bundle []byte
	// Logger is the App's logger, for console output from JS.
	Logger *slog.Logger
}

// RuntimeFactory builds a [Runtime] from an SSR bundle.
type RuntimeFactory func(RuntimeConfig) (Runtime, error)

// WithRuntimeFactory sets how the App builds its Runtime, for example
//
//	gosolid.WithRuntimeFactory(quickjs.Factory(quickjs.Config{}))
//
// Without a dev proxy, [New] calls fn once with ssr.js from [WithDist] and
// fails if the build has no ssr.js or fn fails. There an explicit
// [WithRuntime] wins and fn is never called.
//
// In dev mode (see [WithDevProxy]) New doesn't call fn. The App calls it
// with the dev server's live bundle for the routes a page shows, the first
// time a page with those routes renders, and again after the bundle
// changes. It closes the Runtimes of an older bundle once their renders
// finish. fn wins over [WithRuntime] in dev mode.
//
// The App owns every Runtime fn returns. [App.Close] closes the ones in use.
func WithRuntimeFactory(fn RuntimeFactory) Option {
	return func(a *App) { a.factory = fn }
}

// LoggerConfig configures the App's logger. See [WithLogger].
type LoggerConfig struct {
	// Handler receives the App's records: a JSON handler, a file, an
	// OpenTelemetry or Sentry bridge. In dev mode records go to
	// NewDevHandler on os.Stderr and to Handler too, when it is set.
	// Otherwise they go to Handler, or to slog.Default's handler when it
	// is nil.
	Handler slog.Handler
	// SetDefault makes New install the App's logger with slog.SetDefault,
	// so the app's own slog calls get the same handlers. It changes global
	// state, so leave it off in tests that run in parallel.
	SetDefault bool
	// DisableRequestLogs turns the request log off. It is on by default
	// with WithLogger. [WithRequestLog] wins over it.
	DisableRequestLogs bool
}

// WithLogger sets up the App's logger, which gets errors the client never
// sees, such as a failed render, the request log (see [WithRequestLog])
// and, through [RuntimeConfig], JS console output. [App.Logger] returns it.
//
// Without WithLogger the App logs to [slog.Default], except in dev mode
// when stderr is a terminal or GOSOLID_LOG_FORMAT=json, where it logs
// through [NewDevHandler] on os.Stderr.
//
// The App writes nothing but slog records, so a production handler such as
// slog.NewJSONHandler(os.Stdout, nil) gets single-line records with no
// ANSI escapes.
func WithLogger(cfg LoggerConfig) Option {
	return func(a *App) { a.logCfg = &cfg }
}

// New returns an App configured by opts. It returns an error when an
// option got a bad value, the build's routes.json is invalid, or the
// [WithRuntimeFactory] can't build a runtime, so a misconfigured server
// fails at startup rather than on its first request.
func New(opts ...Option) (*App, error) {
	a := &App{
		limits:        DefaultLimits(),
		logger:        slog.Default(),
		caps:          map[string]capEntry{},
		middlewares:   map[string]mwEntry{},
		clientMeta:    map[string]bool{},
		trailingSlash: TrailingSlashRedirect,
	}
	for _, opt := range opts {
		if opt != nil {
			opt(a)
		}
	}
	if err := errors.Join(a.errs...); err != nil {
		return nil, err
	}
	a.setupLogger()
	if a.dev == nil && a.dist != nil {
		web, err := distRoot(a.dist)
		if err != nil {
			return nil, fmt.Errorf("gosolid[GS801]: WithDist: %w", err)
		}
		m, err := loadMatcher(web)
		if err != nil {
			return nil, fmt.Errorf("gosolid[GS802]: %w", err)
		}
		a.webFS = web
		a.routes.Store(m)
		a.rootFiles = rootFiles(web, m)
		a.hashedFiles = hashedFiles(web)
	}
	if !a.buildIDSet {
		switch {
		case a.dev != nil:
			a.buildID = DevBuildID
		case a.webFS != nil:
			id, err := hashBuild(a.webFS)
			if err != nil {
				return nil, fmt.Errorf("gosolid[GS803]: build ID: %w", err)
			}
			a.buildID = id
		}
	}
	if a.dev == nil && a.factory != nil && a.rt.Load() == nil {
		if err := a.buildRuntime(); err != nil {
			return nil, err
		}
	}
	a.mux = http.NewServeMux()
	a.mux.HandleFunc(ClientPrefix, a.serveAsset)
	a.mux.HandleFunc(DataPath, a.serveData)
	a.mux.HandleFunc("/", a.serveRoot)
	if a.dev != nil {
		a.dev.start(a)
	}
	if a.logCfg != nil && a.logCfg.SetDefault {
		slog.SetDefault(a.logger)
	}
	return a, nil
}

// setupLogger picks the App's logger and request log default from its
// LoggerConfig.
func (a *App) setupLogger() {
	cfg := a.logCfg
	if cfg == nil {
		if a.dev != nil {
			if l := defaultDevLogger(); l != nil {
				a.logger = l
			}
		}
		return
	}
	var h slog.Handler
	switch {
	case a.dev != nil && cfg.Handler != nil:
		h = slog.NewMultiHandler(NewDevHandler(os.Stderr, DevLogOptions{}), cfg.Handler)
	case a.dev != nil:
		h = NewDevHandler(os.Stderr, DevLogOptions{})
	case cfg.Handler != nil:
		h = cfg.Handler
	default:
		h = slog.Default().Handler()
	}
	a.logger = slog.New(h)
	if a.requestLog == nil {
		on := !cfg.DisableRequestLogs
		a.requestLog = &on
	}
}

// buildRuntime runs the factory on the build's ssr.js.
func (a *App) buildRuntime() error {
	if a.webFS == nil {
		return errors.New("gosolid[GS804]: WithRuntimeFactory needs a build: set WithDist, or WithDevProxy in dev")
	}
	bundle, err := fs.ReadFile(a.webFS, SSRFile)
	if err != nil {
		return fmt.Errorf("gosolid[GS805]: reading the SSR bundle (run vite build, or set WithDevProxy in dev): %w", err)
	}
	rt, err := a.factory(RuntimeConfig{Bundle: bundle, Logger: a.logger})
	if err != nil {
		return fmt.Errorf("gosolid[GS806]: building the runtime: %w", err)
	}
	if rt == nil {
		return errors.New("gosolid[GS807]: the runtime factory returned no runtime")
	}
	a.rt.Store(&runtimeSlot{rt: rt, owned: true})
	return nil
}

// distRoot returns the directory of fsys that holds the build: fsys
// itself, or its dist/ when the root has none of the build's files.
func distRoot(fsys fs.FS) (fs.FS, error) {
	for _, name := range []string{RoutesFile, SSRFile, ClientDir} {
		if _, err := fs.Stat(fsys, name); err == nil {
			return fsys, nil
		}
	}
	if isDir(fsys, "dist") {
		return fs.Sub(fsys, "dist")
	}
	return fsys, nil
}

// hashBuild names a build by its files: the first 12 hex digits of a
// SHA-256 over every file's path and contents, in lexical order, so any
// change to the routes, the SSR bundle or a client asset changes it.
func hashBuild(web fs.FS) (string, error) {
	h := sha256.New()
	var size [8]byte
	err := fs.WalkDir(web, ".", func(name string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		b, err := fs.ReadFile(web, name)
		if err != nil {
			return err
		}
		h.Write([]byte(name))
		binary.BigEndian.PutUint64(size[:], uint64(len(b)))
		h.Write(size[:])
		h.Write(b)
		return nil
	})
	if err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil))[:12], nil
}

// Logger returns the App's logger. See [WithLogger].
func (a *App) Logger() *slog.Logger {
	if a == nil || a.logger == nil {
		return slog.Default()
	}
	return a.logger
}

// Close closes the Runtimes the App built with its [WithRuntimeFactory] and
// waits for renders on them to finish. Page requests after Close get 503.
// A Runtime set with [WithRuntime] is left open. Close is safe to call more
// than once, and on a nil App.
func (a *App) Close() error {
	if a == nil {
		return nil
	}
	a.swapMu.Lock()
	if a.closed {
		a.swapMu.Unlock()
		return nil
	}
	a.closed = true
	old := a.rt.Swap(nil)
	a.swapMu.Unlock()
	err := old.retire()
	if a.dev != nil {
		err = errors.Join(err, a.dev.closeRuntimes())
	}
	return err
}

// matcher returns the active route matcher, nil when the app has no
// routes.json.
func (a *App) matcher() *Matcher { return a.routes.Load() }

// BuildID returns the build ID: the one [WithBuildID] set, or the one New
// picked.
func (a *App) BuildID() string { return a.buildID }

// ResolveViews sets the function that splits a request into router views,
// e.g. a background page plus a peek drawer read from ?p=. Without it every
// request renders a single "page" view of the request path. A view the app
// shows on another path that fn leaves out has no middleware context here, so
// the server renders its fallback and the browser loads its route.
//
// fn can call [App.Match] to pick views from the route a path matches, its
// meta and its parent page, for example to render a bare visit to an
// overlay route over its parent:
//
//	app.ResolveViews(func(r *http.Request) []gosolid.ViewRequest {
//		path := r.URL.EscapedPath()
//		m, ok := app.Match(path)
//		if !ok || m.Meta["overlay"] == nil || m.ParentPath == "" {
//			return nil // the default single view
//		}
//		return []gosolid.ViewRequest{
//			{Name: gosolid.DefaultView, Path: m.ParentPath},
//			{Name: "overlay", Path: path},
//		}
//	})
//
// In dev mode the App refreshes the route manifest from the dev server
// before it calls fn, so Match sees the routes the page will render with.
func (a *App) ResolveViews(fn func(*http.Request) []ViewRequest) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.resolve = fn
}

// PathMatch is what [App.Match] returns: the route a path matched and the
// path of the page above it.
type PathMatch struct {
	RouteMatch
	// ParentPath is the nearest path above the matched one that another
	// route matches, with the matched path's escaped param values kept:
	// "/projects/abc" for "/projects/abc/edit" when "/projects/{id}" is a
	// route. It is "" when no such path exists. See [Matcher.ParentPath].
	// Under [TrailingSlashAlways] it ends in a slash, as links to it do.
	ParentPath string
}

// Match matches rawPath against the App's routes. rawPath is an escaped
// URL path without a query, such as r.URL.EscapedPath() or a view's Path.
// The result holds the route (its ID and path pattern in Route), the
// unescaped Params, the merged Meta of the route and its layouts, and
// ParentPath. Every {"$search": name} in its Data binds to "". A trailing
// slash is dropped, so "/machines/" matches the route at "/machines" (see
// [Matcher.Match]).
//
// Match reports false when no route matches rawPath, when rawPath is unsafe
// (see [ValidatePath]), and when the App has no routes. The not-found route
// never matches. The result shares no memory with the App, so changing it
// changes nothing else.
//
// Match uses the same routes as page requests: the build's routes.json, or
// in dev mode the manifest last fetched from the dev server, which the App
// refreshes before calling the [App.ResolveViews] function.
func (a *App) Match(rawPath string) (PathMatch, bool) {
	mx := a.matcher()
	rm, ok, err := mx.Match(rawPath)
	if err != nil || !ok {
		return PathMatch{}, false
	}
	parent := mx.ParentPath(rawPath)
	if parent != "" {
		parent = mx.pagePath(parent, a.trailingSlash)
	}
	return PathMatch{RouteMatch: rm, ParentPath: parent}, true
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

// loadMatcher compiles routes.json from the root of the build. It returns a nil
// Matcher and no error when the file doesn't exist.
func loadMatcher(webFS fs.FS) (*Matcher, error) {
	b, err := fs.ReadFile(webFS, RoutesFile)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("%s: %w", RoutesFile, err)
	}
	return parseMatcher(b)
}

// Handle registers a loader or capability under name, which routes use in
// cap("name", ...). Handle panics if name is invalid or already registered,
// the same way [http.ServeMux.Handle] does.
func (a *App) Handle(name string, e Endpoint) {
	if e == nil {
		panic(fmt.Sprintf("gosolid[GS701]: nil endpoint for %q", name))
	}
	if !validName(name) {
		panic(fmt.Sprintf("gosolid[GS702]: invalid capability name %q", name))
	}
	entry := e.endpoint()
	entry.info.Name = name
	a.mu.Lock()
	defer a.mu.Unlock()
	if _, dup := a.caps[name]; dup {
		panic(fmt.Sprintf("gosolid[GS703]: capability %q registered twice", name))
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
		panic(fmt.Sprintf("gosolid[GS704]: nil middleware for %q", name))
	}
	if !validName(name) {
		panic(fmt.Sprintf("gosolid[GS705]: invalid middleware name %q", name))
	}
	entry := m.interceptor()
	entry.info.Name = name
	a.mu.Lock()
	defer a.mu.Unlock()
	if _, dup := a.middlewares[name]; dup {
		panic(fmt.Sprintf("gosolid[GS706]: middleware %q registered twice", name))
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
// with the middleware's server value attached, for [Middleware.FromContext]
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
	v, _, err := e.run(ctx, name, r, rule, a.limits)
	if err != nil {
		return nil, err
	}
	return context.WithValue(ctx, e.key, v), nil
}

// ServeHTTP serves the app. Before routing, it rejects URLs longer than
// Limits.MaxURLLength (414) and queries with more than
// Limits.MaxQueryParams parameters (400). Then it serves:
//
//   - /__gosolid/...: always 404. Those paths belong to the Vite dev
//     server, and the App only fetches them itself.
//   - with a dev proxy (see [WithDevProxy]): Vite's client modules, HMR
//     WebSocket and /_client/ assets, forwarded to Vite
//   - with any [WithRedirect], [WithProxy] or [WithRewrite] rule: a path
//     [ValidatePath] rejects gets 400. Then the first matching redirect
//     answers, else the first matching proxy forwards the request, else
//     the first matching rewrite changes the path the steps below see.
//   - /_client/... from the build's "client" directory (see [WithDist]), with a strong ETag per
//     encoding: a pre-compressed .br or .gz sibling, or gzip made on the
//     fly, when Accept-Encoding allows it. Files under assets/ that the
//     build lists as named by their hash are immutable, and the rest are
//     revalidated.
//   - GET or HEAD of a file in the "client" directory outside assets/, such
//     as /favicon.ico or /robots.txt, the same way. A file never hides a
//     route without params at the same path. Dotfiles and dot folders such
//     as .well-known/ aren't served (see [WithDist]).
//   - /_data?path=...: the route's data as an NDJSON stream (see
//     [DataStreamFrame]), after the route's middleware chain lets it
//     through
//   - every other GET or HEAD: rendered by the Runtime, after each view's
//     middleware chain (see [App.RunMiddlewareChain]) lets it through. A
//     redirect stop answers 302, a status stop its code, and any other
//     chain error 500, all without calling the Runtime. A page no route
//     matches gets 404 and the not-found route, if there is one. A path
//     with a trailing slash its route doesn't need, such as /machines/,
//     gets a 308 to /machines with the query kept, unless a rewrite made
//     it or a [WithRedirect] rule matches /machines. [WithTrailingSlash]
//     changes which spelling redirects, or turns the redirect off.
func (a *App) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if !a.guardIngress(w, r) {
		return
	}
	if strings.HasPrefix(r.URL.Path, DevInternalPrefix) {
		http.NotFound(w, r)
		return
	}
	if a.dev != nil && a.dev.proxies(r) {
		a.dev.serveProxy(w, r)
		return
	}
	if a.tracing() && traceFrom(r.Context()) == nil {
		t, tw, tr := a.beginTrace(w, r)
		defer a.finishTrace(t, tw, tr)
		w, r = tw, tr
	}
	if a.hasRules() {
		if r = a.applyRules(w, r); r == nil {
			return
		}
	}
	if a.buildID != "" {
		w.Header().Set(HeaderBuildID, a.buildID)
	}
	a.mux.ServeHTTP(w, r)
}

func writeJSONError(w http.ResponseWriter, status int, code string) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]string{"error": code})
}
