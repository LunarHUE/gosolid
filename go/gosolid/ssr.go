package gosolid

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"sync"
	"time"
)

// ErrRuntimeBusy means a [Runtime] had no free engine for a render. The
// handler answers 503 Service Unavailable with Retry-After: 1. A Runtime
// reports it by returning an error that wraps ErrRuntimeBusy or that has a
// Busy() bool method returning true, so engines don't have to import this
// package's errors.
var ErrRuntimeBusy = errors.New("gosolid[GS811]: runtime busy")

// ErrUndeclaredCapability means the runtime asked for a capability that no
// rendered route declares in its data. Test with errors.Is.
var ErrUndeclaredCapability = errors.New("gosolid[GS812]: capability not declared by the route")

// isBusy reports whether err says the runtime was out of engines.
func isBusy(err error) bool {
	if errors.Is(err, ErrRuntimeBusy) {
		return true
	}
	var b interface{ Busy() bool }
	return errors.As(err, &b) && b.Busy()
}

// serveRender renders a page with the active Runtime.
//
// With a routes.json, the first view decides the status: when no route
// matches it, the response is 404 with the not-found route rendered, or a
// plain 404 when the manifest has no not-found route. A later view no route
// matches renders the not-found route without changing the status. The
// runtime may only load the capabilities the rendered routes declare.
//
// Middlewares and loaders add response headers with [ResponseHeader]. A
// loader that returns a status or redirect stop before the runtime writes
// its first byte sets the page's status: Status(404) answers 404 with the
// rendered page, and a redirect answers 302 with no body. A stop that
// comes after the first byte can't change the response.
func (a *App) serveRender(w http.ResponseWriter, r *http.Request) {
	t := traceFrom(r.Context())
	t.claim(KindSSR, "")
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, http.StatusText(http.StatusMethodNotAllowed), http.StatusMethodNotAllowed)
		return
	}
	views, err := a.resolveRequestViews(r)
	if err != nil {
		http.Error(w, http.StatusText(http.StatusBadRequest), http.StatusBadRequest)
		return
	}
	a.timedDevSync(r.Context(), t)

	ctx, headers := withResponseHeaders(r.Context())
	r = r.WithContext(ctx)
	status := http.StatusOK
	loader := LoaderFunc(a.Call)
	var contexts []map[string]any
	var routeIDs []string
	route := ""
	if mx := a.matcher(); mx != nil {
		matches, err := MatchViews(mx, views)
		if err != nil {
			if errors.Is(err, ErrBadPath) {
				http.Error(w, http.StatusText(http.StatusBadRequest), http.StatusBadRequest)
				return
			}
			a.logger.ErrorContext(ctx, "gosolid: route match failed", "path", r.URL.EscapedPath(), "err", err)
			t.fail(err)
			http.Error(w, http.StatusText(http.StatusInternalServerError), http.StatusInternalServerError)
			return
		}
		notFound, hasNotFound := mx.NotFound()
		for i := range matches {
			if matches[i].Matched {
				continue
			}
			if i == 0 {
				if !hasNotFound {
					http.NotFound(w, r)
					return
				}
				status = http.StatusNotFound
			}
			if hasNotFound {
				matches[i].Match = notFound
			}
		}
		if len(matches) > 0 {
			t.route(matches[0].Match)
			route = matches[0].Match.Route.ID
		}
		// Middleware decides before the runtime wakes: a denied request
		// never reaches Render or a loader.
		mwStart := time.Now()
		ctx, contexts, err = a.runViewChains(r, matches)
		mwDur := time.Since(mwStart)
		t.update(func(ev *RequestEvent) { ev.Middleware = mwDur })
		if err != nil {
			t.stop(err)
			headers.apply(w.Header())
			a.writeChainError(w, r, err)
			return
		}
		loader = a.scopedLoader(matches)
		routeIDs = renderRouteIDs(matches)
	}

	rt, release, err := a.renderRuntime(ctx, t, routeIDs)
	defer release()
	if err != nil {
		// Only dev mode builds a runtime here. A client that hung up gets nothing.
		if ctx.Err() != nil {
			return
		}
		t.fail(err)
		a.logger.WarnContext(ctx, "gosolid: dev reload failed", "url", r.URL.RequestURI(), "err", err)
		headers.apply(w.Header())
		a.writeDevRenderError(w, r, route, err)
		return
	}
	if rt == nil {
		http.Error(w, "gosolid[GS813]: no runtime configured", http.StatusServiceUnavailable)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	renderStart := time.Now()
	rw := &renderWriter{w: w, status: status, start: renderStart, trace: t, headers: headers}
	req := RenderRequest{URL: r.URL.RequestURI(), BuildID: a.buildID, Views: views, Contexts: contexts}
	err = rt.Render(ctx, req, rw.control.watch(loader), rw)
	renderDur := time.Since(renderStart)
	t.update(func(ev *RequestEvent) { ev.Render = renderDur })
	if err == nil {
		rw.commit()
		return
	}
	t.fail(err)
	busy := isBusy(err)
	if busy {
		a.logger.WarnContext(ctx, "gosolid: runtime busy", "url", req.URL, "err", err)
	} else {
		attrs := []any{"url", req.URL, "err", err}
		if a.dev != nil {
			if hint := browserGlobalHint(err); hint != "" {
				attrs = append(attrs, "hint", hint)
			}
		}
		a.logger.ErrorContext(ctx, "gosolid: render failed", attrs...)
	}
	if rw.committed {
		// Headers and part of the body are out; the status can't change.
		return
	}
	if code, location := rw.control.get(); code != 0 {
		// A loader stopped the render before anything went out: answer
		// with its status or redirect, not a 500.
		if location != "" {
			rw.commit()
			return
		}
		w.Header().Del("Content-Type")
		headers.apply(w.Header())
		http.Error(w, http.StatusText(code), code)
		return
	}
	w.Header().Del("Content-Type")
	if busy {
		w.Header().Set("Retry-After", "1")
		http.Error(w, http.StatusText(http.StatusServiceUnavailable), http.StatusServiceUnavailable)
		return
	}
	// Dev mode shows the error; production never puts it in the body.
	if a.dev != nil {
		a.writeDevRenderError(w, r, route, err)
		return
	}
	http.Error(w, http.StatusText(http.StatusInternalServerError), http.StatusInternalServerError)
}

// scopedLoader returns a LoaderFunc that runs only the capabilities the
// routes in matches declare in their data, so a page's JS can't call one its
// route never asked for.
func (a *App) scopedLoader(matches []ViewMatch) LoaderFunc {
	allowed := map[string]bool{}
	for i := range matches {
		for _, d := range matches[i].Match.Data {
			allowed[d.Capability] = true
		}
	}
	return func(ctx context.Context, name string, input json.RawMessage) (any, error) {
		if !allowed[name] {
			a.logger.WarnContext(ctx, "gosolid: runtime called an undeclared capability", "capability", name)
			return nil, fmt.Errorf("%w: %q", ErrUndeclaredCapability, name)
		}
		start := time.Now()
		v, err := a.Call(ctx, name, input)
		if t := traceFrom(ctx); t != nil {
			l := LoaderTiming{Capability: name, Duration: time.Since(start), OK: err == nil}
			if err != nil {
				l.ErrCode = dataErrorCode(ctx, err)
			}
			t.loader(l)
		}
		return v, err
	}
}

// renderWriter holds back the status until the runtime writes or flushes,
// so a render that fails first can still become a 500 or 503, and a loader
// that returns a status or redirect stop first can set the status.
type renderWriter struct {
	w         http.ResponseWriter
	status    int
	committed bool
	// redirected drops the body of a page a loader redirected.
	redirected bool
	headers    *ResponseHeaders
	control    renderControl
	// start and trace time the first flush, the streamed shell.
	start   time.Time
	trace   *requestTrace
	flushed bool
}

func (rw *renderWriter) commit() {
	if rw.committed {
		return
	}
	rw.committed = true
	h := rw.w.Header()
	if rw.headers != nil {
		rw.headers.apply(h)
	}
	status := rw.status
	if code, location := rw.control.get(); code != 0 {
		status = code
		if location != "" {
			rw.redirected = true
			h.Del("Content-Type")
			h.Set("Location", location)
		}
	}
	rw.w.WriteHeader(status)
}

func (rw *renderWriter) Write(p []byte) (int, error) {
	rw.commit()
	if rw.redirected {
		return len(p), nil
	}
	return rw.w.Write(p)
}

// Flush sends the status and forwards to the underlying writer when it
// supports flushing, so runtimes can stream chunks.
func (rw *renderWriter) Flush() {
	if !rw.flushed {
		rw.flushed = true
		shell := time.Since(rw.start)
		rw.trace.update(func(ev *RequestEvent) { ev.Shell = shell })
	}
	rw.commit()
	if f, ok := rw.w.(http.Flusher); ok {
		f.Flush()
	}
}

// watch wraps loader so the status and redirect stops it returns are
// recorded.
func (c *renderControl) watch(loader LoaderFunc) LoaderFunc {
	return func(ctx context.Context, name string, input json.RawMessage) (any, error) {
		v, err := loader(ctx, name, input)
		c.observe(err)
		return v, err
	}
}

// SetWriteDeadline sets the write deadline on the underlying connection, so
// a runtime can bound each write to a slow client. It returns an error
// matching http.ErrNotSupported when the writer has no deadlines.
func (rw *renderWriter) SetWriteDeadline(t time.Time) error {
	return http.NewResponseController(rw.w).SetWriteDeadline(t)
}

// Unwrap lets http.ResponseController reach the underlying writer.
func (rw *renderWriter) Unwrap() http.ResponseWriter { return rw.w }

// runtimeSlot holds one Runtime. Renders hold mu for reading; closing the
// runtime takes it for writing, so Close waits for renders in flight.
type runtimeSlot struct {
	rt Runtime
	// owned says the App built rt and closes it when it is done with it.
	owned  bool
	mu     sync.RWMutex
	closed bool
}

// retire waits for the renders on s to finish, marks it closed so no new
// render picks it, and closes its Runtime when the App owns it. It is safe
// on a nil slot.
func (s *runtimeSlot) retire() error {
	if s == nil || s.rt == nil {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return nil
	}
	s.closed = true
	if !s.owned {
		return nil
	}
	return s.rt.Close()
}

// acquireRuntime returns the active Runtime and a func to call when the
// render is done. The Runtime is nil when none is set.
func (a *App) acquireRuntime() (rt Runtime, release func()) {
	for {
		s := a.rt.Load()
		if s == nil || s.rt == nil {
			return nil, func() {}
		}
		s.mu.RLock()
		if !s.closed {
			return s.rt, s.mu.RUnlock
		}
		// Swapped out and closed since the Load: the next Load sees the
		// new one.
		s.mu.RUnlock()
	}
}
