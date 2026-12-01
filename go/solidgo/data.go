package solidgo

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"time"
)

// DevBuildID is the build ID a /_data match frame carries when the app has
// none set with [WithBuildID]. The frame needs one, and a dev server has no
// build to name.
const DevBuildID = "dev"

// serveData answers GET /_data?path=<escaped path> with an NDJSON stream.
//
// A missing, repeated or unsafe path gets 400 {"error":"bad_path"}, and a
// path no route matches gets 404 {"error":"no_route"}, unless the manifest
// has a not-found route: then the stream is that route's, sent with status
// 404. A matched path streams a match frame, then runs the route's
// middleware chain. A redirect or status stop sends one control frame and
// ends the stream. Otherwise a context frame carries the values the
// middlewares returned, when there are any, and the route's data descriptors run at once, under
// Limits.DataTimeout, and each result is written and flushed as it settles,
// followed by done. Only the capabilities the route declares ever run.
func (a *App) serveData(w http.ResponseWriter, r *http.Request) {
	t := traceFrom(r.Context())
	t.claim(KindData, "")
	h := w.Header()
	h.Set("Cache-Control", "no-store")
	h.Set("X-Content-Type-Options", "nosniff")
	if r.Method != http.MethodGet {
		h.Set("Allow", http.MethodGet)
		http.Error(w, http.StatusText(http.StatusMethodNotAllowed), http.StatusMethodNotAllowed)
		return
	}
	q, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil || len(q["path"]) != 1 {
		writeJSONError(w, http.StatusBadRequest, CodeBadPath)
		return
	}
	target := q["path"][0]
	t.claim(KindData, target)
	a.timedDevSync(r.Context(), t)
	mx := a.matcher()
	match, ok, err := mx.Match(target)
	switch {
	case errors.Is(err, ErrBadPath):
		writeJSONError(w, http.StatusBadRequest, CodeBadPath)
		return
	case err != nil:
		a.logger.ErrorContext(r.Context(), "solidgo: /_data match failed", "err", err)
		t.fail(err)
		http.Error(w, http.StatusText(http.StatusInternalServerError), http.StatusInternalServerError)
		return
	}
	status := http.StatusOK
	if !ok {
		if match, ok = mx.NotFound(); !ok {
			writeJSONError(w, http.StatusNotFound, CodeNoRoute)
			return
		}
		status = http.StatusNotFound
	}
	t.route(match)

	s := newDataStream(w, ndjsonCodec{})
	h.Set("Content-Type", s.codec.contentType())
	w.WriteHeader(status)
	buildID := a.buildID
	if buildID == "" {
		buildID = DevBuildID
	}
	if s.send(DataStreamFrame{Type: FrameMatch, BuildID: buildID, Route: match.Route.ID, Params: match.Params}) != nil {
		return
	}

	// Middleware decides before any loader starts.
	mwStart := time.Now()
	res, err := a.RunMiddlewareChain(r.Context(), pageRequest(r, target), match)
	mwDur := time.Since(mwStart)
	t.update(func(ev *RequestEvent) { ev.Middleware = mwDur })
	if err != nil {
		t.stop(err)
		if r.Context().Err() == nil {
			f := a.chainErrorFrame(r, target, err)
			t.update(func(ev *RequestEvent) {
				ev.Status = f.Status
				if f.Type == FrameRedirect {
					ev.Status = http.StatusFound
				}
				if ev.Status == http.StatusInternalServerError {
					ev.Err = err
				}
			})
			_ = s.send(f)
		}
		return
	}
	if len(res.Context) > 0 {
		b, err := json.Marshal(res.Context)
		if err != nil {
			err = fmt.Errorf("encode middleware context: %w", err)
			a.logger.ErrorContext(r.Context(), "solidgo: /_data middleware context failed", "path", target, "err", err)
			t.update(func(ev *RequestEvent) {
				ev.Status = http.StatusInternalServerError
				ev.Err = err
			})
			_ = s.send(DataStreamFrame{Type: FrameStatus, Status: http.StatusInternalServerError})
			return
		}
		if s.send(DataStreamFrame{Type: FrameContext, Context: b}) != nil {
			return
		}
	}
	dataStart := time.Now()
	ok = a.streamData(res.Ctx, r, s, match.Data)
	dataDur := time.Since(dataStart)
	t.update(func(ev *RequestEvent) { ev.Data = dataDur })
	if !ok {
		return
	}
	_ = s.send(DataStreamFrame{Type: FrameDone})
}

// pageRequest returns a clone of the /_data request r whose URL is the page
// at target, an escaped path [ValidatePath] accepted, with no query. A
// middleware then sees the same URL it would on a cold load of the page, so
// a login redirect's next= points at the page and not at /_data.
func pageRequest(r *http.Request, target string) *http.Request {
	pr := r.Clone(r.Context())
	if u, err := url.Parse(target); err == nil {
		pr.URL.Path, pr.URL.RawPath, pr.URL.RawQuery = u.Path, u.RawPath, ""
		pr.RequestURI = pr.URL.RequestURI()
	}
	return pr
}

// chainErrorFrame turns a middleware chain error into the control frame
// that ends the stream. Errors other than a same-origin redirect or a
// status stop are logged and become status 500, so their text stays on the
// server.
func (a *App) chainErrorFrame(r *http.Request, target string, err error) DataStreamFrame {
	var re *RedirectError
	if errors.As(err, &re) && !re.External {
		return DataStreamFrame{Type: FrameRedirect, Location: re.Location}
	}
	var se *StatusError
	if errors.As(err, &se) {
		return DataStreamFrame{Type: FrameStatus, Status: se.Code}
	}
	if re != nil {
		// The redirect frame holds only same-origin paths.
		err = fmt.Errorf("external redirect can't be sent on /_data: %w", err)
	}
	a.logger.ErrorContext(r.Context(), "solidgo: /_data middleware chain failed", "path", target, "err", err)
	return DataStreamFrame{Type: FrameStatus, Status: http.StatusInternalServerError}
}

// streamData runs every descriptor at once and sends a data frame for each
// as it settles. When Limits.DataTimeout passes, each key still running
// gets a timeout frame without waiting for its loader to return. It reports
// whether the stream may go on to done: false means the client went away
// or a write failed.
func (a *App) streamData(parent context.Context, r *http.Request, s *dataStream, data []ResolvedData) bool {
	if len(data) == 0 {
		return true
	}
	ctx, cancel := context.WithTimeout(parent, a.limits.DataTimeout)
	defer cancel()
	t := traceFrom(r.Context())
	start := time.Now()
	type settled struct {
		frame DataStreamFrame
		cap   string
		dur   time.Duration
	}
	results := make(chan settled, len(data))
	for _, d := range data {
		go func() {
			began := time.Now()
			f := a.runData(ctx, r, d)
			results <- settled{f, d.Capability, time.Since(began)}
		}()
	}
	pending := make(map[string]bool, len(data))
	for _, d := range data {
		pending[d.Key] = true
	}
	for len(pending) > 0 {
		select {
		case res := <-results:
			f := res.frame
			delete(pending, f.Key)
			t.loader(loaderTiming(f, res.cap, res.dur))
			if s.send(f) != nil {
				return false
			}
		case <-ctx.Done():
			if r.Context().Err() != nil {
				return false
			}
			for _, d := range data {
				if !pending[d.Key] {
					continue
				}
				a.logger.WarnContext(ctx, "solidgo: /_data loader timed out", "key", d.Key, "capability", d.Capability)
				f := failedFrame(d.Key, ErrCodeTimeout)
				t.loader(loaderTiming(f, d.Capability, time.Since(start)))
				if s.send(f) != nil {
					return false
				}
			}
			return true
		}
	}
	return true
}

// runData calls one descriptor's capability and returns its data frame. A
// panic or error becomes a failed frame whose code is all the client
// learns; the error itself is logged.
func (a *App) runData(ctx context.Context, r *http.Request, d ResolvedData) (f DataStreamFrame) {
	defer func() {
		if p := recover(); p != nil {
			f = a.loaderFailed(ctx, r, d, fmt.Errorf("panic: %v", p))
		}
	}()
	v, err := a.Call(ctx, d.Capability, d.Input)
	if err != nil {
		return a.loaderFailed(ctx, r, d, err)
	}
	b, err := json.Marshal(v)
	if err != nil {
		return a.loaderFailed(ctx, r, d, fmt.Errorf("encode result: %w", err))
	}
	ok := true
	return DataStreamFrame{Type: FrameData, Key: d.Key, OK: &ok, Data: b}
}

// loaderTiming describes the loader that produced the data frame f.
func loaderTiming(f DataStreamFrame, capability string, d time.Duration) LoaderTiming {
	l := LoaderTiming{Key: f.Key, Capability: capability, Duration: d, OK: f.OK != nil && *f.OK}
	if f.Error != nil {
		l.ErrCode = f.Error.Code
	}
	return l
}

func (a *App) loaderFailed(ctx context.Context, r *http.Request, d ResolvedData, err error) DataStreamFrame {
	code := dataErrorCode(ctx, err)
	if r.Context().Err() == nil {
		level := slog.LevelError
		if code != ErrCodeLoaderFailed {
			level = slog.LevelWarn
		}
		a.logger.Log(ctx, level, "solidgo: /_data loader failed", "key", d.Key, "capability", d.Capability, "code", code, "err", err)
	}
	return failedFrame(d.Key, code)
}

// dataErrorCode maps a loader error to the code a client sees: a 404 status
// stop is not_found, 401 and 403 are forbidden, a passed deadline is
// timeout, and anything else is loader_failed.
func dataErrorCode(ctx context.Context, err error) ErrorCode {
	var se *StatusError
	if errors.As(err, &se) {
		switch se.Code {
		case http.StatusNotFound:
			return ErrCodeNotFound
		case http.StatusUnauthorized, http.StatusForbidden:
			return ErrCodeForbidden
		}
	}
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return ErrCodeTimeout
	}
	return ErrCodeLoaderFailed
}

func failedFrame(key string, code ErrorCode) DataStreamFrame {
	ok := false
	return DataStreamFrame{Type: FrameData, Key: key, OK: &ok, Error: &DataError{Code: code}}
}

// dataStream writes frames with a codec and flushes after each one, so the
// client sees every frame as soon as it exists.
type dataStream struct {
	w     http.ResponseWriter
	rc    *http.ResponseController
	codec streamCodec
}

func newDataStream(w http.ResponseWriter, codec streamCodec) *dataStream {
	return &dataStream{w: w, rc: http.NewResponseController(w), codec: codec}
}

func (s *dataStream) send(f DataStreamFrame) error {
	if err := s.codec.writeFrame(s.w, f); err != nil {
		return err
	}
	if err := s.rc.Flush(); err != nil && !errors.Is(err, http.ErrNotSupported) {
		return err
	}
	return nil
}
