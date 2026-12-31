package gosolid

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"sync"
	"time"
)

// Request kinds a [RequestEvent] carries.
const (
	// KindSSR is a page render.
	KindSSR = "ssr"
	// KindData is a /_data stream.
	KindData = "data"
	// KindAsset is a static file under /_client/ or at the site root.
	KindAsset = "asset"
	// KindHTTP is a request [App.LogMiddleware] saw that the App didn't
	// serve itself, or one a [WithRedirect] or [WithProxy] rule answered.
	KindHTTP = "http"
)

// Outcomes a [MiddlewareStep] ends with.
const (
	// StepNext means the middleware let the request through.
	StepNext = "next"
	// StepRedirect means the middleware answered with a redirect.
	StepRedirect = "redirect"
	// StepStatus means the middleware stopped the request with a status.
	StepStatus = "status"
	// StepError means the middleware failed, or its rule didn't decode.
	StepError = "error"
)

// RequestEvent describes one finished request. [WithRequestObserver] gets
// one for every page render, /_data stream and static asset the App serves,
// and for every request through [App.LogMiddleware]. A zero duration means
// the phase didn't run.
//
// RouteID and Pattern come from routes.json, so they have as many values as
// the app has routes and are safe as metric or log labels. Path is the raw
// request path and isn't.
type RequestEvent struct {
	// Kind is [KindSSR], [KindData], [KindAsset] or [KindHTTP].
	Kind   string
	Method string
	// Path is the escaped request path, without the query. For /_data it is
	// the page path the stream is for, not /_data.
	Path string
	// RouteID is the matched route's ID, "" when no route matched.
	RouteID string
	// Pattern is the matched route's path pattern, such as
	// "/machines/{id}".
	Pattern string
	// Status is the HTTP status the handler wrote to its ResponseWriter. A
	// /_data stream that a middleware stopped reports the stop: the status
	// frame's code, or 302 for a redirect frame. A handler that panicked
	// before it wrote anything reports 500, although the client got no
	// response. One that panicked later keeps the status it wrote, which
	// net/http may still have been buffering, so the client may not have
	// seen it. When the client left before the handler wrote anything, Status
	// is 200 and Aborted is set.
	Status int
	// Bytes counts the response body bytes written.
	Bytes int64
	// Total is the time from the App getting the request to the handler
	// returning.
	Total time.Duration
	// Compile is the time spent bringing routes and the SSR bundle up to
	// date with the dev server. It is zero outside dev mode.
	Compile time.Duration
	// Middleware is the time the middleware chains took, and
	// MiddlewareSteps has one entry per middleware that ran, in order.
	Middleware      time.Duration
	MiddlewareSteps []MiddlewareStep
	// Shell is the time from the start of the render to the runtime's first
	// flush, the streamed page's shell. It is zero when the render never
	// flushed before it finished.
	Shell time.Duration
	// Data is the time the route's loaders took on /_data.
	Data time.Duration
	// Render is the time the runtime spent rendering the page.
	Render time.Duration
	// Loaders has one entry per loader that ran, in the order they
	// settled. SSR loaders have no Key.
	Loaders []LoaderTiming
	// Redirect is where the request was sent, by a middleware, a loader, a
	// [WithRedirect] rule or the trailing-slash policy. BlockedBy names the
	// middleware that stopped the request, if one did.
	Redirect  string
	BlockedBy string
	// Aborted is set when the client went away before the response ended.
	Aborted bool
	// Err is the server-side error, if the request failed with one: a
	// required loader's when it made an SSR page a 5xx, or the panic of the
	// handler. A panic with an error wraps it, so errors.Is finds
	// [http.ErrAbortHandler] when the handler cut the response off on
	// purpose, as a [WithProxy] rule does when its upstream breaks off. When
	// the client went away first, such an abort sets only Aborted, and so does
	// a page render the client left. Err's text never reaches the client.
	Err error
}

// MiddlewareStep is one middleware's run within a [RequestEvent].
type MiddlewareStep struct {
	Name     string
	Duration time.Duration
	// Outcome is [StepNext], [StepRedirect], [StepStatus] or [StepError].
	Outcome string
	// Status is the code of a status stop, and Location the target of a
	// redirect.
	Status   int
	Location string
}

// LoaderTiming is one loader's run within a [RequestEvent].
type LoaderTiming struct {
	// Key is the route's data key, "" for a loader the SSR runtime called.
	Key        string
	Capability string
	Duration   time.Duration
	OK         bool
	// ErrCode is what the client saw when OK is false. It is "" for a loader
	// that redirected the request.
	ErrCode ErrorCode
}

// WithRequestObserver sets a function the App calls with a [RequestEvent]
// after each request it serves. It runs on the request's goroutine once the
// handler has returned, so it should be quick: hand the event to a channel
// or batch it rather than doing I/O. ctx is the request's context, which
// may already be canceled. Several observers run in the order given.
func WithRequestObserver(fn func(context.Context, RequestEvent)) Option {
	return func(a *App) {
		if fn != nil {
			a.observers = append(a.observers, fn)
		}
	}
}

// WithRequestLog turns logging every request on or off. Each request
// becomes one "request" record at Info, Warn for 4xx and Error for 5xx,
// with the [RequestEvent] as flat attributes. Without this option it is on
// with [WithLogger] (see [LoggerConfig.DisableRequestLogs]) and in dev mode
// (see [WithDevProxy]), and off otherwise.
func WithRequestLog(on bool) Option {
	return func(a *App) { a.requestLog = &on }
}

// LogMiddleware wraps next, a handler the App doesn't serve such as an API
// or login route, so its requests reach the request observers and the
// request log the same way the App's own do, as [KindHTTP]. A request next
// passes on to the App is reported once, with the App's kind.
func (a *App) LogMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if traceFrom(r.Context()) != nil {
			next.ServeHTTP(w, r)
			return
		}
		t, tw, r := a.beginTrace(w, r)
		t.kind = KindHTTP
		defer a.finishTrace(t, tw, r)
		next.ServeHTTP(tw, r)
	})
}

// requestTrace collects a [RequestEvent] while a request runs.
type requestTrace struct {
	start time.Time
	kind  string
	path  string

	mu  sync.Mutex
	ev  RequestEvent
	end bool
}

type traceKey struct{}

func traceFrom(ctx context.Context) *requestTrace {
	t, _ := ctx.Value(traceKey{}).(*requestTrace)
	return t
}

// tracing reports whether anything consumes request events.
func (a *App) tracing() bool { return len(a.observers) > 0 || a.requestLogOn() }

func (a *App) beginTrace(w http.ResponseWriter, r *http.Request) (*requestTrace, *traceWriter, *http.Request) {
	t := &requestTrace{start: time.Now()}
	tw := &traceWriter{ResponseWriter: w}
	return t, tw, r.WithContext(context.WithValue(r.Context(), traceKey{}, t))
}

// finishTrace is [App.endTrace] for a handler that may be panicking. It must
// be deferred itself, or recover sees nothing. The panic goes on with its own
// value, even when an observer panics too.
func (a *App) finishTrace(t *requestTrace, tw *traceWriter, r *http.Request) {
	if p := recover(); p != nil {
		defer panic(p)
		t.panicked(r.Context(), p, tw)
	}
	a.endTrace(t, tw, r)
}

// endTrace finishes t and reports it, unless no handler claimed the request
// by setting its kind.
func (a *App) endTrace(t *requestTrace, tw *traceWriter, r *http.Request) {
	t.mu.Lock()
	t.end = true
	ev := t.ev
	t.mu.Unlock()
	if t.kind == "" {
		return
	}
	ev.Kind = t.kind
	ev.Method = r.Method
	ev.Path = t.path
	if ev.Path == "" {
		ev.Path = r.URL.EscapedPath()
	}
	if ev.Status == 0 {
		ev.Status = tw.status()
	}
	ev.Bytes = tw.bytes
	ev.Total = time.Since(t.start)
	if r.Context().Err() != nil {
		ev.Aborted = true
	}
	ctx := r.Context()
	for _, fn := range a.observers {
		fn(ctx, ev)
	}
	if a.requestLogOn() {
		a.logRequest(ctx, ev)
	}
}

func (a *App) requestLogOn() bool {
	if a.requestLog != nil {
		return *a.requestLog
	}
	return a.dev != nil
}

// logRequest writes ev as one "request" record.
func (a *App) logRequest(ctx context.Context, ev RequestEvent) {
	level := slog.LevelInfo
	switch {
	case ev.Status >= 500:
		level = slog.LevelError
	case ev.Status >= 400:
		level = slog.LevelWarn
	}
	if !a.logger.Enabled(ctx, level) {
		return
	}
	a.logger.LogAttrs(ctx, level, RequestLogMessage, ev.attrs()...)
}

// RequestLogMessage is the message of the records [WithRequestLog] writes.
const RequestLogMessage = "request"

// ms turns d into milliseconds with microsecond precision.
func ms(d time.Duration) float64 { return float64(d.Microseconds()) / 1000 }

// attrs flattens the event for a log record. Durations are float
// milliseconds under keys ending in _ms; phases that didn't run are left
// out.
func (ev RequestEvent) attrs() []slog.Attr {
	out := []slog.Attr{
		slog.String("kind", ev.Kind),
		slog.String("method", ev.Method),
		slog.String("path", ev.Path),
	}
	if ev.RouteID != "" {
		out = append(out, slog.String("route", ev.RouteID), slog.String("pattern", ev.Pattern))
	}
	out = append(out,
		slog.Int("status", ev.Status),
		slog.Int64("bytes", ev.Bytes),
		slog.Float64("total_ms", ms(ev.Total)),
	)
	for _, p := range []struct {
		key string
		d   time.Duration
	}{
		{"compile_ms", ev.Compile},
		{"middleware_ms", ev.Middleware},
		{"shell_ms", ev.Shell},
		{"data_ms", ev.Data},
		{"render_ms", ev.Render},
	} {
		if p.d > 0 {
			out = append(out, slog.Float64(p.key, ms(p.d)))
		}
	}
	if len(ev.MiddlewareSteps) > 0 {
		steps := make([]map[string]any, len(ev.MiddlewareSteps))
		for i, s := range ev.MiddlewareSteps {
			m := map[string]any{"name": s.Name, "ms": ms(s.Duration), "outcome": s.Outcome}
			if s.Status != 0 {
				m["status"] = s.Status
			}
			if s.Location != "" {
				m["location"] = s.Location
			}
			steps[i] = m
		}
		out = append(out, slog.Any("middleware", steps))
	}
	if len(ev.Loaders) > 0 {
		loaders := make([]map[string]any, len(ev.Loaders))
		for i, l := range ev.Loaders {
			m := map[string]any{"capability": l.Capability, "ms": ms(l.Duration), "ok": l.OK}
			if l.Key != "" {
				m["key"] = l.Key
			}
			if l.ErrCode != "" {
				m["code"] = string(l.ErrCode)
			}
			loaders[i] = m
		}
		out = append(out, slog.Any("loaders", loaders))
	}
	if ev.Redirect != "" {
		out = append(out, slog.String("redirect", ev.Redirect))
	}
	if ev.BlockedBy != "" {
		out = append(out, slog.String("blocked_by", ev.BlockedBy))
	}
	if ev.Aborted {
		out = append(out, slog.Bool("aborted", true))
	}
	if ev.Err != nil {
		out = append(out, slog.String("err", ev.Err.Error()))
	}
	return out
}

// update runs fn on the event under the trace's lock, unless the request
// already ended. A nil trace does nothing, so call sites needn't check.
func (t *requestTrace) update(fn func(ev *RequestEvent)) {
	if t == nil {
		return
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	if !t.end {
		fn(&t.ev)
	}
}

// claim sets the request kind, and the path to report when it isn't the
// request's own.
func (t *requestTrace) claim(kind, path string) {
	if t != nil {
		t.kind, t.path = kind, path
	}
}

func (t *requestTrace) route(m RouteMatch) {
	t.update(func(ev *RequestEvent) { ev.RouteID, ev.Pattern = m.Route.ID, m.Route.Path })
}

// stop records where the middleware chain stopped the request.
func (t *requestTrace) stop(err error) {
	t.update(func(ev *RequestEvent) {
		if n := len(ev.MiddlewareSteps); n > 0 && ev.MiddlewareSteps[n-1].Outcome != StepNext {
			ev.BlockedBy = ev.MiddlewareSteps[n-1].Name
		}
		var re *RedirectError
		if errors.As(err, &re) {
			ev.Redirect = re.Location
		}
	})
}

// fail records err. An earlier error stays unless err already wraps it, so
// a render that fails after a loader did reports both.
func (t *requestTrace) fail(err error) {
	t.update(func(ev *RequestEvent) {
		if ev.Err != nil && !errors.Is(err, ev.Err) {
			err = errors.Join(ev.Err, err)
		}
		ev.Err = err
	})
}

// panicked records that the handler panicked with p. The status is what it
// wrote to tw, flushed or not, or 500 when it wrote nothing.
func (t *requestTrace) panicked(ctx context.Context, p any, tw *traceWriter) {
	wrote := tw.code != 0 || tw.hijacked
	if wrote && p == any(http.ErrAbortHandler) && errors.Is(ctx.Err(), context.Canceled) {
		// The client left mid-stream, and httputil.ReverseProxy stops this
		// way then. endTrace sets Aborted.
		return
	}
	err, ok := p.(error)
	if ok {
		err = fmt.Errorf("panic: %w", err)
	} else {
		err = fmt.Errorf("panic: %v", p)
	}
	t.fail(err)
	if !wrote {
		t.update(func(ev *RequestEvent) {
			if ev.Status == 0 {
				ev.Status = http.StatusInternalServerError
			}
		})
	}
}

// step records one middleware run.
func (t *requestTrace) step(name string, d time.Duration, err error) {
	s := MiddlewareStep{Name: name, Duration: d, Outcome: StepNext}
	var re *RedirectError
	var se *StatusError
	switch {
	case err == nil:
	case errors.As(err, &re):
		s.Outcome, s.Location = StepRedirect, re.Location
	case errors.As(err, &se):
		s.Outcome, s.Status = StepStatus, se.Code
	default:
		s.Outcome = StepError
	}
	t.update(func(ev *RequestEvent) { ev.MiddlewareSteps = append(ev.MiddlewareSteps, s) })
}

func (t *requestTrace) loader(l LoaderTiming) {
	t.update(func(ev *RequestEvent) { ev.Loaders = append(ev.Loaders, l) })
}

// traceWriter counts the status and body bytes of a response.
type traceWriter struct {
	http.ResponseWriter
	code  int
	bytes int64
	// hijacked says the handler took over the connection.
	hijacked bool
}

func (w *traceWriter) status() int {
	if w.code == 0 {
		return http.StatusOK
	}
	return w.code
}

func (w *traceWriter) WriteHeader(code int) {
	if w.code == 0 && code >= 200 {
		w.code = code
	}
	w.ResponseWriter.WriteHeader(code)
}

func (w *traceWriter) Write(p []byte) (int, error) {
	if w.code == 0 {
		w.code = http.StatusOK
	}
	n, err := w.ResponseWriter.Write(p)
	w.bytes += int64(n)
	return n, err
}

// Flush forwards to the underlying writer, so streaming still works. A
// flush before any status was written writes a 200.
func (w *traceWriter) Flush() {
	err := http.NewResponseController(w.ResponseWriter).Flush()
	if w.code == 0 && !errors.Is(err, http.ErrNotSupported) {
		w.code = http.StatusOK
	}
}

// Hijack forwards to the underlying writer, for WebSocket upgrades through
// [App.LogMiddleware].
func (w *traceWriter) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	c, rw, err := http.NewResponseController(w.ResponseWriter).Hijack()
	if err == nil {
		w.hijacked = true
	}
	return c, rw, err
}

// Unwrap lets http.ResponseController reach the underlying writer.
func (w *traceWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }
