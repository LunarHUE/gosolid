package gosolid

import (
	"context"
	"errors"
	"math"
	"net/http"
	"sync"
)

// ErrNotFound is the status stop for 404 Not Found. When the loader of a
// required key returns it, the page shows not-found.tsx, and a cold render
// answers 404. An optional key fails with not_found and leaves the page
// alone. errors.Is matches it against Status(404).
var ErrNotFound error = &StatusError{Code: http.StatusNotFound}

// ResponseHeaders collects headers that middlewares and loaders want on a
// rendered page, such as Cache-Control, Vary or Set-Cookie. Get one with
// [ResponseHeader]. It is safe for concurrent use, so loaders running in
// parallel can all write to it.
//
// The headers go out when the page commits its status, just before the
// shell's first byte. Writes after that are dropped. The framing headers
// Content-Type, Content-Length, Content-Encoding, Transfer-Encoding,
// Connection, Trailer, Upgrade and Location, and the build ID header, are
// the framework's, and writes to them are dropped too: use [Redirect] for a
// Location.
//
// An [http.Handler] around the App may have set headers on the response
// already. Add keeps their values and Set replaces them. Get and Del see
// only what was written here.
type ResponseHeaders struct {
	mu sync.Mutex
	h  http.Header
	// replace has the keys Set wrote, whose values take the place of the
	// response's own.
	replace map[string]bool
	sent    bool
}

type responseKey struct{}

// ResponseHeader returns the response headers of the page render ctx
// belongs to. Outside a render, such as in a unit test, in a /_data request
// or with a plain context.Background(), it returns a fresh ResponseHeaders
// that nothing reads, so callers never need a nil check.
func ResponseHeader(ctx context.Context) *ResponseHeaders {
	if rh, ok := ctx.Value(responseKey{}).(*ResponseHeaders); ok {
		return rh
	}
	return &ResponseHeaders{}
}

func withResponseHeaders(ctx context.Context) (context.Context, *ResponseHeaders) {
	rh := &ResponseHeaders{}
	return context.WithValue(ctx, responseKey{}, rh), rh
}

// reservedHeaders are the headers ResponseHeaders never writes.
var reservedHeaders = map[string]bool{
	"Content-Type":      true,
	"Content-Length":    true,
	"Content-Encoding":  true,
	"Transfer-Encoding": true,
	"Connection":        true,
	"Trailer":           true,
	"Upgrade":           true,
	"Location":          true,
	HeaderBuildID:       true,
}

// edit runs f on the header map unless key is reserved or the headers
// were sent. It reports whether f ran.
func (rh *ResponseHeaders) edit(key string, f func(h http.Header, key string)) bool {
	key = http.CanonicalHeaderKey(key)
	if key == "" || reservedHeaders[key] {
		return false
	}
	rh.mu.Lock()
	defer rh.mu.Unlock()
	if rh.sent {
		return false
	}
	if rh.h == nil {
		rh.h = http.Header{}
	}
	f(rh.h, key)
	return true
}

// Set replaces the values of key, and any an outer handler set. It reports
// false when key is reserved or the headers already went out, and the value
// was dropped.
func (rh *ResponseHeaders) Set(key, value string) bool {
	return rh.edit(key, func(h http.Header, k string) {
		h[k] = []string{value}
		if rh.replace == nil {
			rh.replace = map[string]bool{}
		}
		rh.replace[k] = true
	})
}

// Add appends a value to key, as for Set-Cookie or Vary, after any an outer
// handler set. It reports false when the value was dropped, as Set does.
func (rh *ResponseHeaders) Add(key, value string) bool {
	return rh.edit(key, func(h http.Header, k string) { h[k] = append(h[k], value) })
}

// Del undoes every Set and Add of key, so an outer handler's values stay. It
// reports false when key is reserved or the headers already went out.
func (rh *ResponseHeaders) Del(key string) bool {
	return rh.edit(key, func(h http.Header, k string) {
		delete(h, k)
		delete(rh.replace, k)
	})
}

// Get returns the first value of key, or "" when there is none.
func (rh *ResponseHeaders) Get(key string) string {
	rh.mu.Lock()
	defer rh.mu.Unlock()
	return rh.h.Get(key)
}

// apply writes the collected headers to dst and seals rh so later writes are
// dropped. The values of a key Set wrote replace dst's, and the rest go after
// them.
func (rh *ResponseHeaders) apply(dst http.Header) {
	rh.mu.Lock()
	defer rh.mu.Unlock()
	if rh.sent {
		return
	}
	rh.sent = true
	for k, v := range rh.h {
		if rh.replace[k] {
			delete(dst, k)
		}
		dst[k] = append(dst[k], v...)
	}
}

// renderControl records how a render's loaders failed, so the page can
// still answer with a status or a redirect if the runtime has not written
// yet.
type renderControl struct {
	mu       sync.Mutex
	location string
	failed   *loaderFailure
	// sealed says the status went out, so no loader can change it.
	sealed bool
}

// loaderFailure is a required key of the first view that failed.
type loaderFailure struct {
	level  int // the layout's level, or math.MaxInt for the page
	key    string
	status int
	err    error
}

// before reports whether f decides the page over other: the outermost level
// does, then a key that found nothing, then the first key by name. The
// router picks the failure it shows in the same order.
func (f *loaderFailure) before(other *loaderFailure) bool {
	if f.level != other.level {
		return f.level < other.level
	}
	if missing := f.status == http.StatusNotFound; missing != (other.status == http.StatusNotFound) {
		return missing
	}
	return f.key < other.key
}

// observe records that the loader of d failed with err for the view at
// index view. A redirect counts from any view and key, and the first one
// wins. Any other failure counts only for a required key of the first view:
// a status stop sets its status, an input over Limits.MaxBodyBytes is a 413,
// and the rest is a 500. It reports whether err is a redirect that came in
// time for the response to honor one.
func (c *renderControl) observe(view int, d ResolvedData, err error) (redirected bool) {
	var re *RedirectError
	if errors.As(err, &re) && re.validate() == nil {
		c.mu.Lock()
		defer c.mu.Unlock()
		if c.sealed {
			return false
		}
		if c.location == "" {
			c.location = re.Location
		}
		return true
	}
	if view != 0 || d.Optional {
		return false
	}
	f := &loaderFailure{level: math.MaxInt, key: d.Key, status: http.StatusInternalServerError, err: err}
	if level, _, keyErr := parseDataKey(d.Key); keyErr == nil && level >= 0 {
		f.level = level
	}
	var se *StatusError
	if errors.As(err, &se) && se.validate() == nil {
		f.status = se.Code
	} else if isInputTooLarge(err) {
		f.status = http.StatusRequestEntityTooLarge
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.sealed && (c.failed == nil || f.before(c.failed)) {
		c.failed = f
	}
	return false
}

// seal is get for the response that is about to go out. Loaders that fail
// later no longer count.
func (c *renderControl) seal() (status int, location string) {
	c.mu.Lock()
	c.sealed = true
	c.mu.Unlock()
	return c.get()
}

// inputTooLarge reports whether the page answers 413 for a loader's input.
func (c *renderControl) inputTooLarge() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.location == "" && c.failed != nil && isInputTooLarge(c.failed.err)
}

// cause returns the error of the loader that makes the page a 5xx, or nil.
func (c *renderControl) cause() error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.location != "" || c.failed == nil || c.failed.status < http.StatusInternalServerError {
		return nil
	}
	return c.failed.err
}

// get returns what the page answers: a redirect, the status of the failure
// that decides the page, or 0 when no loader failed it.
func (c *renderControl) get() (status int, location string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	switch {
	case c.location != "":
		return http.StatusFound, c.location
	case c.failed != nil:
		return c.failed.status, ""
	}
	return 0, ""
}
