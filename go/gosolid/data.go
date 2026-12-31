package gosolid

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// DevBuildID is the build ID a /_data match frame carries when the app has
// none set with [WithBuildID]. The frame needs one, and a dev server has no
// build to name.
const DevBuildID = "dev"

// serveData answers GET /_data?path=<escaped path>[&skip=<levels>] with an
// NDJSON stream. path may end in a query, as in "/machines?page=2", which
// fills the {"$search": name} inputs of the route's data. skip lists layout
// levels, as in "0,1", whose data the client already has: their loaders
// don't run and their keys get no frames.
//
// The page URL in path has Limits.MaxURLLength to itself, measured before it
// was escaped for this query, as on a full load of the page. A longer one gets 414.
//
// A missing, repeated or unsafe path or skip gets 400 {"error":"bad_path"}, and a
// path no route matches gets 404 {"error":"no_route"}, unless the manifest
// has a not-found route: then the stream is that route's, sent with status
// 404. The route's middleware chain runs first. A redirect or status stop
// sends one control frame and nothing else, so a denied request never
// sees the route's ID or params. Otherwise the stream starts with a match
// frame, then a context frame carries the values the middlewares returned,
// when there are any, and the route's data descriptors run at once, under
// Limits.DataTimeout, and each result is written and flushed as it settles,
// followed by done. When a required key finds nothing, the middlewares the
// not-found page has beyond the route's run before that key's frame, which a
// second context frame with their values precedes, and the page's own data
// follows. A redirect or status from them ends the stream. A loader's same-origin redirect ends the stream with a
// redirect frame instead. Only the capabilities the route declares ever run.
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
	if err != nil || len(q["path"]) != 1 || len(q["skip"]) > 1 {
		writeJSONError(w, http.StatusBadRequest, CodeBadPath)
		return
	}
	target := q["path"][0]
	rawPath, rawQuery, _ := strings.Cut(target, "?")
	t.claim(KindData, rawPath)
	query, err := a.targetQuery(rawQuery)
	if err != nil {
		writeJSONError(w, http.StatusBadRequest, CodeBadPath)
		return
	}
	if _, err := parseSkip(q.Get("skip"), 0); err != nil {
		writeJSONError(w, http.StatusBadRequest, CodeBadPath)
		return
	}
	a.timedDevSync(r.Context(), t)
	mx := a.matcher()
	match, ok, err := mx.MatchQuery(rawPath, query)
	switch {
	case errors.Is(err, ErrBadPath):
		writeJSONError(w, http.StatusBadRequest, CodeBadPath)
		return
	case err != nil:
		a.logger.ErrorContext(r.Context(), "gosolid: /_data match failed", "err", err)
		t.fail(err)
		http.Error(w, http.StatusText(http.StatusInternalServerError), http.StatusInternalServerError)
		return
	}
	status := http.StatusOK
	if !ok {
		if match, ok = mx.NotFoundQuery(query); !ok {
			writeJSONError(w, http.StatusNotFound, CodeNoRoute)
			return
		}
		status = http.StatusNotFound
	}
	t.route(match)

	// Middleware decides before any loader starts, and before the stream
	// says which route matched: a denied request learns nothing about the
	// route, not even its ID or params.
	mwStart := time.Now()
	res, err := a.RunMiddlewareChain(r.Context(), pageRequest(r, target), match)
	mwDur := time.Since(mwStart)
	t.update(func(ev *RequestEvent) { ev.Middleware = mwDur })
	s := newDataStream(w, ndjsonCodec{})
	h.Set("Content-Type", s.codec.contentType())
	if err != nil {
		t.stop(err)
		if r.Context().Err() != nil {
			return
		}
		f := a.chainErrorFrame(r, rawPath, err)
		t.update(func(ev *RequestEvent) {
			ev.Status = f.Status
			if f.Type == FrameRedirect {
				ev.Status = http.StatusFound
			}
			if ev.Status == http.StatusInternalServerError {
				ev.Err = err
			}
		})
		w.WriteHeader(status)
		_ = s.send(f)
		return
	}

	var ctxJSON []byte
	if len(res.Context) > 0 {
		if ctxJSON, err = json.Marshal(res.Context); err != nil {
			err = fmt.Errorf("encode middleware context: %w", err)
			a.logger.ErrorContext(r.Context(), "gosolid: /_data middleware context failed", "path", rawPath, "err", err)
			t.update(func(ev *RequestEvent) {
				ev.Status = http.StatusInternalServerError
				ev.Err = err
			})
			w.WriteHeader(status)
			_ = s.send(DataStreamFrame{Type: FrameStatus, Status: http.StatusInternalServerError})
			return
		}
	}

	w.WriteHeader(status)
	buildID := a.buildID
	if buildID == "" {
		buildID = DevBuildID
	}
	if s.send(DataStreamFrame{Type: FrameMatch, BuildID: buildID, Route: match.Route.ID, Params: match.Params}) != nil {
		return
	}
	if ctxJSON != nil {
		if s.send(DataStreamFrame{Type: FrameContext, Context: ctxJSON}) != nil {
			return
		}
	}
	dataStart := time.Now()
	// parseSkip accepted it above.
	skip, _ := parseSkip(q.Get("skip"), len(match.Route.Layouts))
	nfCtx := res.Ctx
	onMissing := func(begun bool) bool {
		var ok bool
		nfCtx, ok = a.streamNotFoundContext(r, target, s, mx, query, match, res, begun || ctxJSON != nil)
		return ok
	}
	missing, ok := a.streamData(res.Ctx, r, s, skipLayouts(match.Data, skip), onMissing)
	if ok && missing {
		_, ok = a.streamData(nfCtx, r, s, mx.notFoundData(query), nil)
	}
	dataDur := time.Since(dataStart)
	t.update(func(ev *RequestEvent) { ev.Data = dataDur })
	if !ok {
		return
	}
	_ = s.send(DataStreamFrame{Type: FrameDone})
}

// streamNotFoundContext runs the middlewares the not-found page has beyond
// match's, before the page takes match's place, and sends their context. A
// client knows that frame by the context or data frame before it, so when
// begun says there was none, match's own, empty context goes first. It sends nothing
// when the page has no middlewares of its own. ctx is what the page's loaders
// run under. ok is false when a write failed or a middleware stopped the
// request. The frame then repeats match's context, and the control frame after
// it ends the stream.
func (a *App) streamNotFoundContext(r *http.Request, target string, s *dataStream, mx *Matcher, query url.Values, match RouteMatch, ran ChainResult, begun bool) (ctx context.Context, ok bool) {
	nf, found := mx.NotFoundQuery(query)
	if !found {
		return ran.Ctx, true
	}
	res, extra, err := a.runNotFoundChain(pageRequest(r, target), match, nf, ran)
	if !extra && err == nil {
		return ran.Ctx, true
	}
	var b []byte
	if err == nil {
		if b, err = json.Marshal(res.Context); err != nil {
			err = fmt.Errorf("encode middleware context: %w", err)
		}
	}
	if err != nil {
		// match's own context frame went out, so this one encodes.
		b, _ = json.Marshal(ran.Context)
	}
	if r.Context().Err() != nil {
		return nil, false
	}
	if !begun && s.send(DataStreamFrame{Type: FrameContext, Context: json.RawMessage("{}")}) != nil {
		return nil, false
	}
	if s.send(DataStreamFrame{Type: FrameContext, Context: b}) != nil {
		return nil, false
	}
	if err != nil {
		t := traceFrom(r.Context())
		t.stop(err)
		path, _, _ := strings.Cut(target, "?")
		f := a.chainErrorFrame(r, path, err)
		if f.Status == http.StatusInternalServerError {
			t.fail(err)
		}
		_ = s.send(f)
		return nil, false
	}
	return res.Ctx, true
}

// targetQuery parses the query of a /_data path. It refuses one with a
// fragment, a control character or more than Limits.MaxQueryParams pairs.
func (a *App) targetQuery(rawQuery string) (url.Values, error) {
	if strings.Contains(rawQuery, "#") || hasControl(rawQuery) || tooManyParams(rawQuery, a.limits.MaxQueryParams) {
		return nil, fmt.Errorf("%w: unsafe query %q", ErrBadPath, rawQuery)
	}
	return parseQuery(rawQuery)
}

func hasControl(s string) bool {
	for i := 0; i < len(s); i++ {
		if c := s[i]; c < 0x20 || c == 0x7f {
			return true
		}
	}
	return false
}

// parseSkip parses the skip param of /_data: layout levels, comma
// separated, such as "0,2". An empty one skips nothing. skip[i] is set
// for each listed level i below layouts, the matched route's layout count;
// higher levels are checked but dropped, so the result never outgrows the
// route, however long the query is.
func parseSkip(raw string, layouts int) (skip []bool, err error) {
	if raw == "" {
		return nil, nil
	}
	for part := range strings.SplitSeq(raw, ",") {
		n, err := strconv.Atoi(part)
		if err != nil || n < 0 || strconv.Itoa(n) != part {
			return nil, fmt.Errorf("%w: skip %q", ErrBadPath, raw)
		}
		if n < layouts {
			if skip == nil {
				skip = make([]bool, layouts)
			}
			skip[n] = true
		}
	}
	return skip, nil
}

// skipLayouts returns data without the keys of the layout levels in skip.
func skipLayouts(data []ResolvedData, skip []bool) []ResolvedData {
	if len(skip) == 0 {
		return data
	}
	out := make([]ResolvedData, 0, len(data))
	for _, d := range data {
		if level, _, err := parseDataKey(d.Key); err == nil && level >= 0 && level < len(skip) && skip[level] {
			continue
		}
		out = append(out, d)
	}
	return out
}

// pageRequest returns a clone of the /_data request r whose URL is the page
// at target, an escaped path [ValidatePath] accepted plus the query the
// client sent with it. A middleware then sees the same URL it would on a
// cold load of the page, so a login redirect's next= points at the page and
// not at /_data.
func pageRequest(r *http.Request, target string) *http.Request {
	pr := r.Clone(r.Context())
	if u, err := url.Parse(target); err == nil {
		pr.URL.Path, pr.URL.RawPath, pr.URL.RawQuery = u.Path, u.RawPath, u.RawQuery
		pr.RequestURI = pr.URL.RequestURI()
	}
	return pr
}

// chainErrorFrame turns a middleware chain error into the control frame
// that ends the stream. Errors other than a same-origin redirect or a
// status stop are logged and become status 500, so their text stays on the
// server. path is the page's, without a query, which can carry tokens or
// personal data.
func (a *App) chainErrorFrame(r *http.Request, path string, err error) DataStreamFrame {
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
	a.logger.ErrorContext(r.Context(), "gosolid: /_data middleware chain failed", "path", path, "err", err)
	return DataStreamFrame{Type: FrameStatus, Status: http.StatusInternalServerError}
}

// streamData runs every descriptor at once and sends a data frame for each
// as it settles. When Limits.DataTimeout passes, each key still running
// gets a timeout frame without waiting for its loader to return. onMissing,
// unless nil, runs before the frame of the first required key that found
// nothing, told whether a data frame went out. It ends the stream by returning false. missing
// reports whether a required key found nothing, and ok whether the stream may
// go on to done: false means the client went away, a write failed or a
// loader redirected.
func (a *App) streamData(parent context.Context, r *http.Request, s *dataStream, data []ResolvedData, onMissing func(begun bool) bool) (missing, ok bool) {
	if len(data) == 0 {
		return false, true
	}
	ctx, cancel := context.WithTimeout(parent, a.limits.DataTimeout)
	defer cancel()
	t := traceFrom(r.Context())
	start := time.Now()
	type settled struct {
		frame DataStreamFrame
		data  ResolvedData
		dur   time.Duration
	}
	results := make(chan settled, len(data))
	for _, d := range data {
		go func() {
			began := time.Now()
			f := a.runData(ctx, r, d)
			results <- settled{f, d, time.Since(began)}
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
			delete(pending, res.data.Key)
			t.loader(loaderTiming(f, res.data, res.dur))
			if f.Error != nil && f.Error.Code == ErrCodeNotFound && !res.data.Optional {
				if !missing && onMissing != nil && !onMissing(len(pending) < len(data)-1) {
					return false, false
				}
				missing = true
			}
			if s.send(f) != nil {
				return false, false
			}
			if f.Type == FrameRedirect {
				t.update(func(ev *RequestEvent) { ev.Redirect = f.Location })
				return false, false
			}
		case <-ctx.Done():
			if r.Context().Err() != nil {
				return false, false
			}
			for _, d := range data {
				if !pending[d.Key] {
					continue
				}
				a.logger.WarnContext(ctx, "gosolid: /_data loader timed out", "key", d.Key, "capability", d.Capability)
				f := failedFrame(d.Key, ErrCodeTimeout)
				t.loader(loaderTiming(f, d, time.Since(start)))
				if s.send(f) != nil {
					return false, false
				}
			}
			return missing, true
		}
	}
	return missing, true
}

// runData calls one descriptor's capability and returns its data frame. A
// same-origin redirect becomes a redirect frame, and any other error or a
// panic a failed frame whose code is all the client learns; the error itself
// is logged.
func (a *App) runData(ctx context.Context, r *http.Request, d ResolvedData) DataStreamFrame {
	b, err := a.loadJSON(ctx, d)
	if err != nil {
		var re *RedirectError
		if errors.As(err, &re) && !re.External && re.validate() == nil {
			return DataStreamFrame{Type: FrameRedirect, Location: re.Location}
		}
		return a.loaderFailed(ctx, r, d, err)
	}
	ok := true
	return DataStreamFrame{Type: FrameData, Key: d.Key, OK: &ok, Data: b}
}

// loaderTiming describes the loader of data, which produced the frame f.
func loaderTiming(f DataStreamFrame, data ResolvedData, d time.Duration) LoaderTiming {
	l := LoaderTiming{Key: data.Key, Capability: data.Capability, Duration: d, OK: f.OK != nil && *f.OK}
	if f.Error != nil {
		l.ErrCode = f.Error.Code
	}
	return l
}

func (a *App) loaderFailed(ctx context.Context, r *http.Request, d ResolvedData, err error) DataStreamFrame {
	code := dataErrorCode(ctx, err)
	if r.Context().Err() == nil {
		level := slog.LevelError
		if code != ErrCodeLoaderFailed || isInputTooLarge(err) {
			level = slog.LevelWarn
		}
		a.logger.Log(ctx, level, "gosolid: /_data loader failed", "key", d.Key, "capability", d.Capability, "code", code, "err", err)
	}
	return failedFrame(d.Key, code)
}

// dataErrorCode is [LoaderErrorCode] for a loader that ran under ctx: once
// ctx's deadline passed, an error that says nothing better is a timeout.
func dataErrorCode(ctx context.Context, err error) ErrorCode {
	code := LoaderErrorCode(err)
	if code == ErrCodeLoaderFailed && errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return ErrCodeTimeout
	}
	return code
}

// LoaderErrorCode maps a loader error to the code a client sees: a 404
// status stop such as [ErrNotFound] is not_found, 401, 403 and
// [ErrUndeclaredCapability] are forbidden, a passed deadline is timeout, and
// anything else is loader_failed. A [Runtime] uses it for the errors its
// [DataFunc] returns.
func LoaderErrorCode(err error) ErrorCode {
	var se *StatusError
	if errors.As(err, &se) {
		switch se.Code {
		case http.StatusNotFound:
			return ErrCodeNotFound
		case http.StatusUnauthorized, http.StatusForbidden:
			return ErrCodeForbidden
		}
	}
	switch {
	case errors.Is(err, ErrUndeclaredCapability):
		return ErrCodeForbidden
	case errors.Is(err, context.DeadlineExceeded):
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
