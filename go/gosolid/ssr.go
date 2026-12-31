package gosolid

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"sync"
	"time"
)

// ErrRuntimeBusy means a [Runtime] had no free engine for a render. The
// handler answers 503 Service Unavailable with Retry-After: 1. A Runtime
// reports it by returning an error that wraps ErrRuntimeBusy or that has a
// Busy() bool method returning true, so engines don't have to import this
// package's errors.
var ErrRuntimeBusy = errors.New("gosolid[GS811]: runtime busy")

// ErrUndeclaredCapability means the runtime asked for data that the
// route of the view it named doesn't declare. Test with errors.Is.
var ErrUndeclaredCapability = errors.New("gosolid[GS812]: data not declared by the route")

// isBusy reports whether err says the runtime was out of engines.
func isBusy(err error) bool {
	if errors.Is(err, ErrRuntimeBusy) {
		return true
	}
	var b interface{ Busy() bool }
	return errors.As(err, &b) && b.Busy()
}

// redirectFailure matches the first line of the error a QuickJS render ends
// with when nothing caught a loader's loader_failed, the code JS sees for a
// redirect. The router's DataLoadError puts GS601 before the code.
var redirectFailure = regexp.MustCompile(`^[^\n]*render failed: (?:gosolid\[GS601\]: )?loader_failed(?:\n|$)`)

// isRedirectFailure reports whether a render that a loader redirected failed
// with err only because it lacked that loader's data. An engine limit, a lost
// worker or another JS error is a failure of its own. QuickJS and the IPC
// worker keep nothing of a JS error but its text.
func isRedirectFailure(err error) bool {
	var re *RedirectError
	return errors.As(err, &re) || redirectFailure.MatchString(err.Error())
}

// clientGone reports whether the client hung up on r. A deadline that an outer
// handler put on the request is the server's doing and doesn't count.
func clientGone(r *http.Request) bool {
	return errors.Is(r.Context().Err(), context.Canceled)
}

// rewrittenKey marks the context of a request a [WithRewrite] rule changed.
type rewrittenKey struct{}

// serveRender renders a page with the active Runtime. A path that
// isn't its page's canonical spelling is redirected first (see redirectSlash).
//
// With a routes.json, the first view decides the status: when no route
// matches it, the response is 404 with the not-found route rendered, or a
// plain 404 when the manifest has no not-found route. A later view no route
// matches renders the not-found route without changing the status. Each
// view's {"$search": name} inputs bind to the request's query when the
// view shows the request's own path, as /_data binds them.
//
// The runtime gets each view's route ID and params, and loads data by
// view and key through a [DataFunc]: Go picks the capability and input
// from routes.json and runs it under that view's middleware context.
//
// Middlewares and loaders add response headers with [ResponseHeader]. A
// loader that fails before the runtime writes its first byte can set the
// page's status. A redirect answers 302 with no body. When a required key of
// the first view fails, Status(404) answers 404, any other status stop its
// own code, an input over Limits.MaxBodyBytes 413, and every other error 500,
// each with the page the runtime rendered for the failure. An optional key,
// or one of another view, leaves the status alone. A failure after the first
// byte can't change the response.
//
// A render that ends because the client hung up isn't a failure. It writes
// nothing more and only leaves a debug record.
func (a *App) serveRender(w http.ResponseWriter, r *http.Request) {
	t := traceFrom(r.Context())
	t.claim(KindSSR, "")
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, http.StatusText(http.StatusMethodNotAllowed), http.StatusMethodNotAllowed)
		return
	}
	// Sync first, so a resolver that calls App.Match sees the dev
	// server's current routes.
	a.timedDevSync(r.Context(), t)
	if a.redirectSlash(w, r, t) {
		return
	}
	views, err := a.resolveRequestViews(r)
	if err != nil {
		http.Error(w, http.StatusText(http.StatusBadRequest), http.StatusBadRequest)
		return
	}

	ctx, valid := a.renderNonce(r.Context())
	if !valid {
		// Not the value: a nonce is a secret until the page is out.
		err := errors.New("the nonce from ContextWithCSPNonce is empty or not base64")
		t.fail(err)
		a.logger.ErrorContext(ctx, "gosolid: invalid CSP nonce", "path", r.URL.Path, "err", err)
		http.Error(w, http.StatusText(http.StatusInternalServerError), http.StatusInternalServerError)
		return
	}
	ctx, headers := withResponseHeaders(ctx)
	r = r.WithContext(ctx)
	status := http.StatusOK
	var (
		contexts []map[string]any
		matches  []ViewMatch
		ctxs     []context.Context
		routes   []RenderRoute
	)
	route := ""
	if mx := a.matcher(); mx != nil {
		query, _ := parseQuery(r.URL.RawQuery)
		matches, err = MatchViews(mx, views, r.URL.EscapedPath(), query)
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
		// MatchViews put the not-found route, if any, in each view nothing
		// matched. The first view decides the status.
		if len(matches) > 0 && !matches[0].Matched {
			if matches[0].Match.Route.ID == "" {
				http.NotFound(w, r)
				return
			}
			status = http.StatusNotFound
		}
		if len(matches) > 0 {
			t.route(matches[0].Match)
			route = matches[0].Match.Route.ID
		}
		// Middleware decides before the runtime wakes: a denied request
		// never reaches Render or a loader.
		mwStart := time.Now()
		ctxs, contexts, err = a.runViewChains(r, matches)
		mwDur := time.Since(mwStart)
		t.update(func(ev *RequestEvent) { ev.Middleware = mwDur })
		if err != nil {
			t.stop(err)
			if clientGone(r) {
				a.logger.DebugContext(ctx, "gosolid: client left during middleware", "path", r.URL.Path, "err", err)
				return
			}
			headers.apply(w.Header())
			a.writeChainError(w, r, err)
			return
		}
		routes = make([]RenderRoute, len(matches))
		for i := range matches {
			m := &matches[i].Match
			params := m.Params
			if params == nil {
				params = map[string]string{}
			}
			routes[i] = RenderRoute{ID: m.Route.ID, Params: params, ClientMetaOnly: a.clientMetaOnly(m.MetaOrder, matches[i].notFoundRoute.MetaOrder)}
		}
	}
	rt, release, err := a.renderRuntime(ctx, t, matches)
	defer release()
	if err != nil {
		// Only dev mode builds a runtime here. A client that hung up gets nothing.
		if ctx.Err() != nil {
			return
		}
		t.fail(err)
		a.logger.WarnContext(ctx, "gosolid: dev reload failed", "path", r.URL.Path, "err", err)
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
	missing := a.notFoundChains(r, matches, ctxs, contexts)
	data := a.viewData(matches, ctxs, missing, rw.control.observe)
	req := RenderRequest{URL: r.URL.RequestURI(), BuildID: a.buildID, Nonce: CSPNonce(ctx), Views: views, Contexts: contexts, Routes: routes, TrailingSlash: a.trailingSlash}
	err = rt.Render(ctx, req, data, rw)
	renderDur := time.Since(renderStart)
	t.update(func(ev *RequestEvent) { ev.Render = renderDur })
	// A render that ran out of time first is still the server's failure.
	if err != nil && clientGone(r) && !errors.Is(err, context.DeadlineExceeded) {
		a.logger.DebugContext(ctx, "gosolid: client left during render", "path", r.URL.Path, "err", err)
		return
	}
	stop := missing.stopped()
	if stop != nil && rw.committed && !clientGone(r) {
		// The shell is out. A later client retry may not see the same error.
		var redirect *RedirectError
		var status *StatusError
		if !errors.As(stop, &redirect) && !errors.As(stop, &status) {
			t.fail(stop)
			a.logger.ErrorContext(ctx, "gosolid: not-found middleware failed after shell", "path", r.URL.EscapedPath(), "err", stop)
		}
	}
	if err == nil {
		rw.commit()
		return
	}
	if stop != nil && !rw.committed {
		// Honor a loader redirect already recorded before the render stopped.
		if _, location := rw.control.get(); location != "" {
			rw.commit()
			return
		}
		// The not-found page's middleware turned the request away, as it
		// would have for a path no route matches.
		t.stop(stop)
		w.Header().Del("Content-Type")
		headers.apply(w.Header())
		a.writeChainError(w, r, stop)
		return
	}
	busy := isBusy(err)
	if _, location := rw.control.get(); location != "" && !rw.committed && isRedirectFailure(err) {
		// The page can't render without the data of the loader that
		// redirected. Any other error is reported below, and the client
		// gets the redirect all the same.
		a.logger.DebugContext(ctx, "gosolid: render stopped by a loader redirect", "path", r.URL.Path, "err", err)
		rw.commit()
		return
	}
	if !rw.committed && rw.control.inputTooLarge() && redirectFailure.MatchString(err.Error()) {
		// The page can't render without the data of the loader whose input
		// was too large, and has no error page of its own.
		a.logger.WarnContext(ctx, "gosolid: render stopped by an oversized input", "path", r.URL.Path, "err", err)
		w.Header().Del("Content-Type")
		headers.apply(w.Header())
		http.Error(w, http.StatusText(http.StatusRequestEntityTooLarge), http.StatusRequestEntityTooLarge)
		return
	}
	if !busy && a.dev != nil {
		routeIDs := make([]string, len(matches))
		for i := range matches {
			routeIDs[i] = matches[i].Match.Route.ID
		}
		err = a.symbolicateError(ctx, err, routeIDs)
	}
	if cause := rw.control.cause(); cause != nil && !rw.committed {
		t.fail(cause)
	}
	t.fail(err)
	if busy {
		a.logger.WarnContext(ctx, "gosolid: runtime busy", "path", r.URL.Path, "err", err)
	} else {
		// The path alone: a query can carry tokens or personal data.
		attrs := []any{"path", r.URL.Path, "err", err}
		if d, ok := DiagnoseRenderError(err); ok {
			attrs = append(attrs, "code", d.Code, "hint", d.Hint)
		}
		a.logger.ErrorContext(ctx, "gosolid: render failed", attrs...)
	}
	if rw.committed {
		// Headers and part of the body are out; the status can't change.
		return
	}
	// Dev mode shows why the render failed rather than a loader's plain 500.
	if code, location := rw.control.get(); code != 0 && (a.dev == nil || code != http.StatusInternalServerError) {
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

// viewData returns the DataFunc a render loads its data with. For view i
// and key, it runs the capability matches[i]'s route declares under key,
// with the input Go bound from the route's params and query, under
// ctxs[i], the view's middleware context. The runtime's ctx still decides
// when a load is canceled. A key the route doesn't declare, or a view out
// of range, fails without running anything. The keys of [Matcher.notFoundData]
// load too, under the context of missing's chain for the view, which
// [notFoundContextKey] gives the runtime. The value is encoded here, so observe hears of every way a
// declared key can fail, unless the render was canceled. An error the runtime
// gets matches [RedirectError] only when the response can still redirect, and
// [LoaderErrorCode] maps it to the code the loader's [LoaderTiming] has.
func (a *App) viewData(matches []ViewMatch, ctxs []context.Context, missing *notFoundChains, observe func(view int, d ResolvedData, err error) (redirected bool)) DataFunc {
	return func(ctx context.Context, view int, key string) (any, error) {
		if view < 0 || view >= len(matches) {
			a.logger.WarnContext(ctx, "gosolid: runtime asked for data of a view that doesn't exist", "view", view, "key", key)
			return nil, fmt.Errorf("%w: view %d", ErrUndeclaredCapability, view)
		}
		if key == notFoundContextKey && matches[view].notFoundRoute.Route.ID != "" {
			res, err := missing.run(view)
			if err != nil {
				return json.RawMessage("null"), nil //nolint:nilerr // serveRender answers with it.
			}
			b, err := json.Marshal(res.Context)
			if err != nil {
				missing.stop(fmt.Errorf("encode middleware context: %w", err))
				return json.RawMessage("null"), nil
			}
			return json.RawMessage(b), nil
		}
		values := ctxs[view]
		d, ok := findData(matches[view].Match.Data, key)
		if !ok {
			if d, ok = findData(matches[view].notFound, key); ok {
				res, err := missing.run(view)
				if err != nil {
					return nil, err
				}
				values = res.Ctx
			}
		}
		if !ok {
			a.logger.WarnContext(ctx, "gosolid: runtime asked for data the route doesn't declare", "route", matches[view].Match.Route.ID, "key", key)
			return nil, fmt.Errorf("%w: route %q has no data %q", ErrUndeclaredCapability, matches[view].Match.Route.ID, key)
		}
		ctx = withValuesFrom(ctx, values)
		start := time.Now()
		v, err := a.loadJSON(ctx, d)
		l := LoaderTiming{Capability: d.Capability, Duration: time.Since(start), OK: err == nil}
		if err != nil {
			canceled := errors.Is(ctx.Err(), context.Canceled)
			if canceled || !observe(view, d, err) {
				l.ErrCode = dataErrorCode(ctx, err)
				var re *RedirectError
				if !canceled && errors.As(err, &re) {
					// Unsafe, or too late. %v hides the redirect from the
					// runtime, so it logs a failure like any other.
					err = fmt.Errorf("redirect not sent: %v", err) //nolint:errorlint // See above.
				}
				if l.ErrCode == ErrCodeTimeout && LoaderErrorCode(err) != ErrCodeTimeout {
					// The loader's own error doesn't say that time ran out.
					err = fmt.Errorf("%w: %w", context.DeadlineExceeded, err)
				}
			}
		}
		traceFrom(ctx).loader(l)
		if err != nil {
			return nil, err
		}
		return v, nil
	}
}

// notFoundChains runs the not-found page's middlewares for the views of one
// render, each at most once and only when the view's data finds nothing.
type notFoundChains struct {
	views []func() (ChainResult, error)
	mu    sync.Mutex
	err   error
}

func (a *App) notFoundChains(r *http.Request, matches []ViewMatch, ctxs []context.Context, contexts []map[string]any) *notFoundChains {
	c := &notFoundChains{views: make([]func() (ChainResult, error), len(matches))}
	for i := range matches {
		c.views[i] = sync.OnceValues(func() (ChainResult, error) {
			vm := &matches[i]
			res, _, err := a.runNotFoundChain(r, vm.Match, vm.notFoundRoute, ChainResult{Ctx: ctxs[i], Context: contexts[i]})
			if err != nil {
				err = fmt.Errorf("view %q: %w", vm.View.Name, err)
				c.stop(err)
			}
			return res, err
		})
	}
	return c
}

func (c *notFoundChains) run(view int) (ChainResult, error) { return c.views[view]() }

// stop records why the render can't show the not-found page. The first wins.
func (c *notFoundChains) stop(err error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.err == nil {
		c.err = err
	}
}

func (c *notFoundChains) stopped() error {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.err
}

// loadJSON calls d's capability and encodes what it returns. A panic
// becomes an error.
func (a *App) loadJSON(ctx context.Context, d ResolvedData) (b json.RawMessage, err error) {
	defer func() {
		if p := recover(); p != nil {
			b, err = nil, fmt.Errorf("panic: %v", p)
		}
	}()
	v, err := a.Call(ctx, d.Capability, d.Input)
	if err != nil {
		return nil, err
	}
	if b, err = json.Marshal(v); err != nil {
		return nil, fmt.Errorf("encode result: %w", err)
	}
	return b, nil
}

// findData returns the descriptor in data under key.
func findData(data []ResolvedData, key string) (ResolvedData, bool) {
	for _, d := range data {
		if d.Key == key {
			return d, true
		}
	}
	return ResolvedData{}, false
}

// valuesCtx is a context whose deadline and cancellation are one
// context's and whose values are another's.
type valuesCtx struct {
	context.Context
	values context.Context
}

func (c valuesCtx) Value(key any) any { return c.values.Value(key) }

// withValuesFrom returns ctx with the values of values instead of its own.
func withValuesFrom(ctx, values context.Context) context.Context {
	return valuesCtx{Context: ctx, values: values}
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
	if code, location := rw.control.seal(); code != 0 {
		status = code
		if cause := rw.control.cause(); cause != nil {
			rw.trace.fail(cause)
		}
		if location != "" {
			rw.redirected = true
			rw.trace.update(func(ev *RequestEvent) { ev.Redirect = location })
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
