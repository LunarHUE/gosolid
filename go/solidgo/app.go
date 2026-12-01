package solidgo

import (
	"context"
	"encoding/json"
	"fmt"
	"io/fs"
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

// App holds an app's registered capabilities and middlewares and serves
// them over HTTP. Create one with [New]. Register everything before calling
// [App.Handler]; registration after that is safe but racy in meaning.
type App struct {
	webFS    fs.FS
	buildID  string
	devProxy *url.URL
	runtime  Runtime
	limits   Limits

	mu          sync.RWMutex
	caps        map[string]capEntry
	middlewares map[string]mwEntry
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

// New returns an App serving client assets from the "client" directory of
// webFS. webFS may be nil when a dev proxy serves the assets.
func New(webFS fs.FS, opts ...Option) *App {
	a := &App{
		webFS:       webFS,
		limits:      DefaultLimits(),
		caps:        map[string]capEntry{},
		middlewares: map[string]mwEntry{},
	}
	for _, opt := range opts {
		opt(a)
	}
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

// Views returns the views for r.
func (a *App) Views(r *http.Request) []ViewRequest {
	a.mu.RLock()
	fn := a.resolve
	a.mu.RUnlock()
	if fn != nil {
		if views := fn(r); len(views) > 0 {
			return views
		}
	}
	return []ViewRequest{{Name: DefaultView, Path: r.URL.Path}}
}

func (a *App) addCap(e capEntry) {
	name := e.info.Name
	if !validName(name) {
		panic(fmt.Sprintf("solidgo: invalid capability name %q", name))
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if _, dup := a.caps[name]; dup {
		panic(fmt.Sprintf("solidgo: capability %q registered twice", name))
	}
	a.caps[name] = e
}

func (a *App) addMiddleware(e mwEntry) {
	name := e.info.Name
	if !validName(name) {
		panic(fmt.Sprintf("solidgo: invalid middleware name %q", name))
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if _, dup := a.middlewares[name]; dup {
		panic(fmt.Sprintf("solidgo: middleware %q registered twice", name))
	}
	a.middlewares[name] = e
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
	return e.call(ctx, input)
}

// RunMiddleware runs the middleware called name with a JSON-encoded rule.
func (a *App) RunMiddleware(ctx context.Context, name string, r *http.Request, params map[string]string, rule json.RawMessage) (Outcome, error) {
	a.mu.RLock()
	e, ok := a.middlewares[name]
	a.mu.RUnlock()
	if !ok {
		return Outcome{}, fmt.Errorf("%w: %q", ErrUnknownMiddleware, name)
	}
	return e.run(ctx, r, params, rule)
}

// Handler serves the app. Before routing, it rejects URLs longer than
// Limits.MaxURLLength (414) and queries with more than
// Limits.MaxQueryParams parameters (400). Then it serves:
//
//   - /_client/... from webFS's "client" directory, or the dev proxy
//   - /_data: not implemented yet (501)
//   - every other GET or HEAD: rendered by the Runtime
func (a *App) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.Handle(ClientPrefix, a.clientHandler())
	mux.HandleFunc(DataPath, func(w http.ResponseWriter, _ *http.Request) {
		writeJSONError(w, http.StatusNotImplemented, "not_implemented")
	})
	mux.HandleFunc("/", a.serveRender)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !a.guardIngress(w, r) {
			return
		}
		if a.buildID != "" {
			w.Header().Set(HeaderBuildID, a.buildID)
		}
		mux.ServeHTTP(w, r)
	})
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
	views := a.Views(r)
	if err := ValidateViews(views, a.limits); err != nil {
		http.Error(w, http.StatusText(http.StatusBadRequest), http.StatusBadRequest)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	tw := &trackingWriter{ResponseWriter: w}
	req := RenderRequest{URL: r.URL.RequestURI(), BuildID: a.buildID, Views: views}
	if err := a.runtime.Render(r.Context(), req, a.Call, tw); err != nil && !tw.wrote {
		http.Error(w, http.StatusText(http.StatusInternalServerError), http.StatusInternalServerError)
	}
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
