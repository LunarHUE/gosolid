//go:build cgo

package quickjs

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/lunarhue/gosolid/go/gosolid"
)

// worker is a pooled engine with the prelude and bundle loaded. st points
// at the render in progress, if any. Host functions run synchronously on
// the render goroutine, inside a cgo call, so they use st without locks.
type worker struct {
	e       *engine
	st      *renderState
	log     *slog.Logger
	timeout time.Duration // bounds host calls made outside a render
}

// boot creates an engine, registers the raw host functions the prelude
// wraps, and runs the prelude and the bundle.
func (r *Runtime) boot() (*worker, error) {
	preludes, err := loadPreludeBytecode()
	if err != nil {
		return nil, fmt.Errorf("compile prelude: %w", err)
	}
	e, err := newEngine(engineConfig{
		memoryLimit:  r.limits.MemoryLimitBytes,
		maxStackSize: r.limits.MaxStackSizeBytes,
	})
	if err != nil {
		return nil, err
	}
	w := &worker{e: e, log: r.log, timeout: r.limits.RenderTimeout}
	type host struct {
		name string
		fn   hostFunc
	}
	hosts := []host{
		{"__qjsWrite", w.hostWrite},
		{"__qjsDone", w.hostDone},
		{"__qjsFetch", w.hostFetch},
		{"__qjsTimer", w.hostTimer},
		{"__qjsClearTimer", w.hostClearTimer},
		{"__qjsLog", w.hostLog},
		{"__qjsInRender", w.hostInRender},
		{"__qjsRandom", r.hostRandom},
		{"__qjsDigest", func(arg string) (string, error) {
			ctx, cancel := w.callContext()
			defer cancel()
			return r.hostDigest(ctx, arg)
		}},
		{"__qjsDomainToASCII", hostDomainToASCII},
		{"__qjsExt", func(arg string) (string, error) { return r.hostExt(w, arg) }},
	}
	// prelude/clock.js wraps Date only when __qjsNow exists, so without a
	// Clock, Date and performance stay native.
	if r.clock != nil {
		hosts = append(hosts, host{"__qjsNow", r.hostNow})
	}
	if r.coll != nil {
		c := &collatorHost{c: r.coll}
		hosts = append(hosts,
			host{"__qjsCollatorOptions", c.options},
			host{"__qjsCollatorSupported", c.supported},
			host{"__qjsCollatorCompare", c.compare},
		)
	}
	for _, h := range hosts {
		if err := e.register(h.name, h.fn); err != nil {
			e.close()
			return nil, err
		}
	}
	for _, p := range preludes {
		if p.name == lockdownPrelude {
			for _, x := range r.ext.preludes {
				if err := e.evalBytecode(x.code); err != nil {
					e.close()
					return nil, fmt.Errorf("run %s prelude: %w", x.name, err)
				}
			}
		}
		if p.name == collatorPrelude && r.coll == nil {
			continue
		}
		if err := e.evalBytecode(p.code); err != nil {
			e.close()
			return nil, fmt.Errorf("run %s: %w", p.name, err)
		}
	}
	if err := e.evalBytecode(r.code); err != nil {
		e.close()
		return nil, fmt.Errorf("load bundle: %w", err)
	}
	if kind, err := e.eval("typeof __render", "boot.js"); err != nil || kind != "function" {
		e.close()
		return nil, errors.New("quickjs: the bundle doesn't define globalThis.__render")
	}
	// A render can't replace __render for the renders after it.
	if err := e.lockGlobal("__render"); err != nil {
		e.close()
		return nil, fmt.Errorf("lock __render: %w", err)
	}
	// If the bundle installed an opt-in Intl polyfill (e.g. @lunarhue/gosolid-intl),
	// lock globalThis.Intl and freeze the Intl namespace so a render can't swap
	// formatters out. Never call lockGlobal when Intl is undefined, or
	// qjs_lock_global would define an own undefined property.
	if hasIntl, err := e.eval("typeof Intl !== 'undefined'", "boot.js"); err == nil && hasIntl == "true" {
		if err := e.lockGlobal("Intl"); err != nil {
			e.close()
			return nil, fmt.Errorf("lock Intl: %w", err)
		}
		if _, err := e.eval("if (typeof Intl === 'object' && Intl !== null) Object.freeze(Intl)", "boot.js"); err != nil {
			e.close()
			return nil, fmt.Errorf("freeze Intl: %w", err)
		}
	}
	if !r.fresh && r.log != nil {
		if used := e.heapSize(); used > r.limits.HeapRecycleWatermarkBytes {
			r.log.Warn("quickjs: engine heap after bundle load exceeds HeapRecycleWatermarkBytes; pooled engines will be discarded after every render (raise quickjs.Limits.HeapRecycleWatermarkBytes)",
				"heap_bytes", used, "watermark_bytes", r.limits.HeapRecycleWatermarkBytes)
		}
	}
	return w, nil
}

// callContext is the context a synchronous host call gets: the render's,
// or outside a render (at module scope) one bounded by RenderTimeout.
func (w *worker) callContext() (context.Context, context.CancelFunc) {
	if w.st != nil {
		return w.st.ctx, func() {}
	}
	return context.WithTimeoutCause(context.Background(), w.timeout, ErrRenderTimeout)
}

type fetchResult struct {
	id      int64
	ok      bool
	payload []byte // JSON on success, a safe error code on failure
}

// renderState is one render's view of the event loop.
type renderState struct {
	ctx    context.Context // for loaders; canceled when the render ends
	cancel context.CancelFunc
	data   gosolid.DataFunc
	log    *slog.Logger
	out    *output

	results  chan fetchResult
	inflight int
	timers   map[int64]time.Time

	maxOutput  int64
	written    int64
	maxTimers  int
	timerCount int // timers scheduled so far, fired or not
	maxFetches int
	fetchCount int // __goFetch calls so far, refused ones included

	maxHostCalls int
	hostCalls    int // extension method calls so far

	done     bool
	jsErr    string // set when the bundle passed an error to __hostDone
	writeErr error
	limitErr error // ErrOutputLimit, ErrTimerLimit, ErrFetchLimit or ErrHostCallLimit
}

func newRenderState(ctx context.Context, data gosolid.DataFunc, out *output, log *slog.Logger, limits Limits) *renderState {
	lctx, cancel := context.WithCancel(ctx)
	st := &renderState{
		ctx:        lctx,
		cancel:     cancel,
		data:       data,
		log:        log,
		out:        out,
		results:    make(chan fetchResult, 16),
		timers:     make(map[int64]time.Time),
		maxOutput:  limits.MaxOutputBytes,
		maxTimers:  limits.MaxTimersPerRender,
		maxFetches: limits.MaxFetchesPerRender,

		maxHostCalls: limits.MaxHostCallsPerRender,
	}
	return st
}

// render calls __render and runs the event loop until the bundle calls
// __hostDone, JS throws, a write fails or ctx ends. Each turn drains the
// promise job queue, then handles one macrotask: a settled fetch, else a
// due timer, else it blocks until one of those can happen.
func (w *worker) render(ctx context.Context, arg []byte, st *renderState) error {
	w.st = st
	defer func() {
		// Once ctx has ended, it cancels the loaders itself. Canceling them here
		// could come first, and they would see Canceled instead of
		// DeadlineExceeded after a timeout.
		if ctx.Err() == nil {
			st.cancel()
		}
		w.st = nil
	}()
	timer := time.NewTimer(time.Hour)
	timer.Stop()
	defer timer.Stop()

	if err := w.e.call("__render", arg); err != nil {
		return w.check(err)
	}
	for {
		if _, err := w.e.pump(); err != nil {
			return w.check(err)
		}
		if err := w.check(nil); err != nil || st.done {
			return err
		}

		select {
		case res := <-st.results:
			if err := w.settle(res); err != nil {
				return w.check(err)
			}
			continue
		default:
		}

		now := time.Now()
		if id, ok := st.dueTimer(now); ok {
			delete(st.timers, id)
			if err := w.e.call("__hostFire", fmt.Appendf(nil, "[%d]", id)); err != nil {
				return w.check(err)
			}
			continue
		}
		if st.inflight == 0 && len(st.timers) == 0 {
			return ErrStalled
		}

		var wake <-chan time.Time
		if at, ok := st.nextDeadline(); ok {
			timer.Reset(at.Sub(now))
			wake = timer.C
		}
		select {
		case res := <-st.results:
			timer.Stop()
			if err := w.settle(res); err != nil {
				return w.check(err)
			}
		case <-wake:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
}

// check turns the render's state plus err from the last JS call into the
// error Render returns. A broken limit or a failed write explains a JS
// exception that a host function threw, so those come first.
func (w *worker) check(err error) error {
	st := w.st
	switch {
	case st.limitErr != nil:
		return st.limitErr
	case st.writeErr != nil:
		return fmt.Errorf("quickjs: write response: %w", st.writeErr)
	case err != nil:
		return err
	case st.done && st.jsErr != "":
		return &jsError{msg: "render failed: " + st.jsErr}
	}
	return nil
}

func (w *worker) settle(res fetchResult) error {
	w.st.inflight--
	args, err := json.Marshal([]any{res.id, res.ok, string(res.payload)})
	if err != nil {
		return err
	}
	return w.e.call("__hostSettle", args)
}

// dueTimer returns the timer with the earliest deadline at or before now.
// Ties go to the lower id, so timers due together fire in the order JS
// set them.
func (st *renderState) dueTimer(now time.Time) (int64, bool) {
	var best int64
	var at time.Time
	found := false
	for id, t := range st.timers {
		if t.After(now) {
			continue
		}
		if !found || t.Before(at) || (t.Equal(at) && id < best) {
			best, at, found = id, t, true
		}
	}
	return best, found
}

func (st *renderState) nextDeadline() (time.Time, bool) {
	var at time.Time
	found := false
	for _, t := range st.timers {
		if !found || t.Before(at) {
			at, found = t, true
		}
	}
	return at, found
}

var errNoRender = errors.New("no render in progress")

// overLimit records a broken limit and interrupts the engine, so the
// exception the host function throws can't be caught and ignored. The
// engine is destroyed after the render, so the interrupt is never cleared.
func (w *worker) overLimit(err error) error {
	if w.st.limitErr == nil {
		w.st.limitErr = err
	}
	w.e.interrupt()
	return err
}

func (w *worker) hostWrite(chunk string) (string, error) {
	st := w.st
	if st == nil || st.done {
		return "", errNoRender
	}
	if st.writeErr != nil {
		return "", errors.New("response write failed")
	}
	if st.limitErr != nil {
		return "", st.limitErr
	}
	if int64(len(chunk)) > st.maxOutput-st.written {
		return "", w.overLimit(ErrOutputLimit)
	}
	st.written += int64(len(chunk))
	if err := st.out.push(chunk); err != nil {
		st.writeErr = err
		return "", errors.New("response write failed")
	}
	return "", nil
}

func (w *worker) hostDone(arg string) (string, error) {
	st := w.st
	if st == nil {
		return "", errNoRender
	}
	var msg *string
	if err := json.Unmarshal([]byte(arg), &msg); err != nil {
		return "", err
	}
	st.done = true
	if msg != nil {
		st.jsErr = *msg
		if st.jsErr == "" {
			st.jsErr = "unknown error"
		}
	}
	return "", nil
}

// hostFetch starts a loader goroutine for __goFetch(view, key). JS names
// only the view and the data key; the DataFunc picks the server function and
// its input from Go's own route match, so nothing JS passes reaches a
// server function as input.
func (w *worker) hostFetch(arg string) (string, error) {
	st := w.st
	if st == nil {
		return "", errNoRender
	}
	var call struct {
		ID   int64  `json:"id"`
		View int    `json:"view"`
		Key  string `json:"key"`
	}
	if err := json.Unmarshal([]byte(arg), &call); err != nil {
		return "", err
	}
	if st.fetchCount >= st.maxFetches {
		return "", w.overLimit(ErrFetchLimit)
	}
	st.fetchCount++
	st.inflight++
	ctx, data, results, log := st.ctx, st.data, st.results, st.log
	go func() {
		res := fetchResult{id: call.ID}
		v, err := callData(ctx, data, call.View, call.Key)
		if err == nil {
			res.payload, err = safeJSON(v)
		}
		if err != nil {
			logLoaderError(ctx, log, call.View, call.Key, err)
			res.payload = []byte(errorCode(err))
		} else {
			res.ok = true
		}
		select {
		case results <- res:
		case <-ctx.Done():
		}
	}()
	return "", nil
}

func callData(ctx context.Context, data gosolid.DataFunc, view int, key string) (v any, err error) {
	defer func() {
		if p := recover(); p != nil {
			err = fmt.Errorf("data %q of view %d panicked: %v", key, view, p)
		}
	}()
	return data(ctx, view, key)
}

// logLoaderError logs a failed loader with the code gosolid's telemetry
// reports for it, at the levels /_data uses: Error for loader_failed, and Warn
// for the other codes and for an input over Limits.MaxBodyBytes, which the
// client sent. A loader that failed after its render was canceled, because the
// client left or the page ended without it, is a Debug record.
func logLoaderError(ctx context.Context, log *slog.Logger, view int, key string, err error) {
	// A redirect is the loader's answer, not a failure. The app sends it.
	var redirect *gosolid.RedirectError
	if errors.As(err, &redirect) || (errorCode(err) == gosolid.ErrCodeTimeout && ctx.Err() != nil) {
		return
	}
	code := gosolid.LoaderErrorCode(err)
	tooLarge := errors.Is(err, gosolid.ErrBadInput) && errors.Is(err, gosolid.ErrBodyTooLarge)
	level := slog.LevelError
	switch {
	case errors.Is(ctx.Err(), context.Canceled):
		level = slog.LevelDebug
	case code != gosolid.ErrCodeLoaderFailed || tooLarge:
		level = slog.LevelWarn
	}
	log.Log(ctx, level, "quickjs: loader failed", "view", view, "key", key, "code", code, "err", err)
}

// errorCode maps a loader error to the code the page sees. A canceled
// loader counts as timed out.
func errorCode(err error) gosolid.ErrorCode {
	if errors.Is(err, context.Canceled) {
		return gosolid.ErrCodeTimeout
	}
	return gosolid.LoaderErrorCode(err)
}

func (w *worker) hostTimer(arg string) (string, error) {
	st := w.st
	if st == nil {
		if w.log != nil {
			w.log.Warn("quickjs: timer scheduled during bundle load was ignored")
		}
		return "noop", nil
	}
	var t struct {
		ID int64   `json:"id"`
		MS float64 `json:"ms"`
	}
	if err := json.Unmarshal([]byte(arg), &t); err != nil {
		return "", err
	}
	if st.timerCount >= st.maxTimers {
		return "", w.overLimit(ErrTimerLimit)
	}
	st.timerCount++
	st.timers[t.ID] = time.Now().Add(time.Duration(t.MS * float64(time.Millisecond)))
	return "", nil
}

func (w *worker) hostClearTimer(arg string) (string, error) {
	if st := w.st; st != nil {
		var id int64
		if err := json.Unmarshal([]byte(arg), &id); err != nil {
			return "", err
		}
		delete(st.timers, id)
	}
	return "", nil
}

// hostInRender returns "1" during a render and "" at module scope.
func (w *worker) hostInRender(string) (string, error) {
	if w.st == nil {
		return "", nil
	}
	return "1", nil
}

// hostLog logs a console call with the render's context, so a handler
// can read request-scoped values such as a trace ID from it. At module
// scope, outside a render, the context is context.Background().
func (w *worker) hostLog(arg string) (string, error) {
	var m struct {
		Level string `json:"level"`
		Msg   string `json:"msg"`
	}
	if err := json.Unmarshal([]byte(arg), &m); err != nil {
		return "", err
	}
	level := slog.LevelInfo
	switch m.Level {
	case "debug":
		level = slog.LevelDebug
	case "warn":
		level = slog.LevelWarn
	case "error":
		level = slog.LevelError
	}
	ctx := context.Background()
	if w.st != nil {
		ctx = w.st.ctx
	}
	w.log.LogAttrs(ctx, level, "js console", slog.String("message", m.Msg), slog.String("source", "ssr"))
	return "", nil
}

// safeJSON encodes v as JSON with <, >, &, U+2028 and U+2029 escaped as
// \uXXXX. The text means the same to a JSON parser, but can't end a
// <script> element or a JS string literal if it ever lands in one.
func safeJSON(v any) ([]byte, error) {
	b, err := json.Marshal(v)
	if err != nil {
		return nil, err
	}
	// json.Marshal escapes these by default. Checking again costs one scan
	// and keeps the guarantee if that default ever changes.
	return escapeJSON(b), nil
}

func escapeJSON(b []byte) []byte {
	if !bytes.ContainsAny(b, "<>&\u2028\u2029") {
		return b
	}
	var out bytes.Buffer
	out.Grow(len(b) + 16)
	for _, c := range string(b) {
		switch c {
		case '<', '>', '&', '\u2028', '\u2029':
			fmt.Fprintf(&out, `\u%04x`, c)
		default:
			out.WriteRune(c)
		}
	}
	return out.Bytes()
}
