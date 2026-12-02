package quickjs

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"time"

	"github.com/lunarhue/gosolid/go/gosolid"
)

// worker is a pooled engine with the prelude and bundle loaded. st points
// at the render in progress, if any. Host functions run synchronously on
// the render goroutine, inside a cgo call, so they use st without locks.
type worker struct {
	e  *engine
	st *renderState
}

// boot creates an engine, registers the raw host functions the prelude
// wraps, and runs the prelude and the bundle.
func (r *Runtime) boot() (*worker, error) {
	e, err := newEngine(engineConfig{
		memoryLimit:  r.limits.MemoryLimitBytes,
		maxStackSize: r.limits.MaxStackSizeBytes,
	})
	if err != nil {
		return nil, err
	}
	w := &worker{e: e}
	hosts := []struct {
		name string
		fn   hostFunc
	}{
		{"__qjsWrite", w.hostWrite},
		{"__qjsDone", w.hostDone},
		{"__qjsFetch", w.hostFetch},
		{"__qjsTimer", w.hostTimer},
		{"__qjsClearTimer", w.hostClearTimer},
		{"__qjsLog", r.hostLog},
	}
	for _, h := range hosts {
		if err := e.register(h.name, h.fn); err != nil {
			e.close()
			return nil, err
		}
	}
	if _, err := e.eval(prelude, "prelude.js"); err != nil {
		e.close()
		return nil, fmt.Errorf("run prelude: %w", err)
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
	return w, nil
}

type fetchResult struct {
	id      int64
	ok      bool
	payload []byte // JSON on success, a safe error code on failure
}

// renderState is one render's view of the event loop.
type renderState struct {
	ctx     context.Context // for loaders; canceled when the render ends
	cancel  context.CancelFunc
	allowed func(name string) bool
	loader  gosolid.LoaderFunc
	log     *slog.Logger
	out     io.Writer
	flusher http.Flusher

	results  chan fetchResult
	inflight int
	timers   map[int64]time.Time

	maxOutput  int64
	written    int64
	maxTimers  int
	timerCount int // timers scheduled so far, fired or not
	maxFetches int
	fetchCount int // __goFetch calls so far, refused ones included

	done     bool
	jsErr    string // set when the bundle passed an error to __hostDone
	writeErr error
	limitErr error // ErrOutputLimit, ErrTimerLimit or ErrFetchLimit
}

func newRenderState(ctx context.Context, allowed func(string) bool, loader gosolid.LoaderFunc, out io.Writer, log *slog.Logger, limits Limits) *renderState {
	lctx, cancel := context.WithCancel(ctx)
	st := &renderState{
		ctx:        lctx,
		cancel:     cancel,
		allowed:    allowed,
		loader:     loader,
		log:        log,
		out:        out,
		results:    make(chan fetchResult, 16),
		timers:     make(map[int64]time.Time),
		maxOutput:  limits.MaxOutputBytes,
		maxTimers:  limits.MaxTimersPerRender,
		maxFetches: limits.MaxFetchesPerRender,
	}
	st.flusher, _ = out.(http.Flusher)
	return st
}

// render calls __render and runs the event loop until the bundle calls
// __hostDone, JS throws, a write fails or ctx ends. Each turn drains the
// promise job queue, then handles one macrotask: a settled fetch, else a
// due timer, else it blocks until one of those can happen.
func (w *worker) render(ctx context.Context, arg []byte, st *renderState) error {
	w.st = st
	defer func() {
		st.cancel()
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
	if _, err := io.WriteString(st.out, chunk); err != nil {
		st.writeErr = err
		return "", errors.New("response write failed")
	}
	if st.flusher != nil {
		st.flusher.Flush()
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

// hostFetch starts a loader goroutine for __goFetch. A name outside the
// render's allowlist fails the call at once, which rejects the promise
// with "forbidden" and leaves nothing for the loop to wait on.
func (w *worker) hostFetch(arg string) (string, error) {
	st := w.st
	if st == nil {
		return "", errNoRender
	}
	var call struct {
		ID    int64           `json:"id"`
		Name  string          `json:"name"`
		Input json.RawMessage `json:"input"`
	}
	if err := json.Unmarshal([]byte(arg), &call); err != nil {
		return "", err
	}
	if st.fetchCount >= st.maxFetches {
		return "", w.overLimit(ErrFetchLimit)
	}
	st.fetchCount++
	if !st.allowed(call.Name) {
		st.log.Warn("quickjs: __goFetch of a capability not allowed for this render", "capability", call.Name)
		return "", errors.New(string(gosolid.ErrCodeForbidden))
	}
	st.inflight++
	ctx, loader, results, log := st.ctx, st.loader, st.results, st.log
	go func() {
		res := fetchResult{id: call.ID}
		v, err := callLoader(ctx, loader, call.Name, call.Input)
		if err == nil {
			res.payload, err = safeJSON(v)
		}
		if err != nil {
			code := errorCode(err)
			if code != gosolid.ErrCodeTimeout || ctx.Err() == nil {
				log.Error("quickjs: loader failed", "capability", call.Name, "code", code, "err", err)
			}
			res.payload = []byte(code)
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

func callLoader(ctx context.Context, loader gosolid.LoaderFunc, name string, input json.RawMessage) (v any, err error) {
	defer func() {
		if p := recover(); p != nil {
			err = fmt.Errorf("loader %q panicked: %v", name, p)
		}
	}()
	return loader(ctx, name, input)
}

// errorCode maps a loader error to the code the page sees.
func errorCode(err error) gosolid.ErrorCode {
	switch {
	case errors.Is(err, gosolid.ErrUnknownCapability):
		return gosolid.ErrCodeNotFound
	case errors.Is(err, context.DeadlineExceeded), errors.Is(err, context.Canceled):
		return gosolid.ErrCodeTimeout
	}
	return gosolid.ErrCodeLoaderFailed
}

func (w *worker) hostTimer(arg string) (string, error) {
	st := w.st
	if st == nil {
		return "", errNoRender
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

func (r *Runtime) hostLog(arg string) (string, error) {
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
	r.log.LogAttrs(context.Background(), level, "js console", slog.String("message", m.Msg), slog.String("source", "ssr"))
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
