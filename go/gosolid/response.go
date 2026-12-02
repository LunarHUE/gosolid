package gosolid

import (
	"context"
	"errors"
	"net/http"
	"sync"
)

// ErrNotFound is the status stop for 404 Not Found. A loader that returns
// it during a cold render makes the page answer 404, and on /_data its key
// fails with not_found. errors.Is matches it against Status(404).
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
type ResponseHeaders struct {
	mu   sync.Mutex
	h    http.Header
	sent bool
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

// Set replaces the values of key. It reports false when key is reserved or
// the headers already went out, and the value was dropped.
func (rh *ResponseHeaders) Set(key, value string) bool {
	return rh.edit(key, func(h http.Header, k string) { h[k] = []string{value} })
}

// Add appends a value to key, as for Set-Cookie or Vary. It reports false
// when the value was dropped, as Set does.
func (rh *ResponseHeaders) Add(key, value string) bool {
	return rh.edit(key, func(h http.Header, k string) { h[k] = append(h[k], value) })
}

// Del removes key. It reports false when the headers already went out.
func (rh *ResponseHeaders) Del(key string) bool {
	return rh.edit(key, func(h http.Header, k string) { delete(h, k) })
}

// Get returns the first value of key, or "" when there is none.
func (rh *ResponseHeaders) Get(key string) string {
	rh.mu.Lock()
	defer rh.mu.Unlock()
	return rh.h.Get(key)
}

// apply copies the collected headers into dst, replacing what dst had for
// each key, and seals rh so later writes are dropped.
func (rh *ResponseHeaders) apply(dst http.Header) {
	rh.mu.Lock()
	defer rh.mu.Unlock()
	if rh.sent {
		return
	}
	rh.sent = true
	for k, v := range rh.h {
		dst[k] = append([]string(nil), v...)
	}
}

// renderControl records the first status or redirect stop a loader
// returned during a render, so the page can still answer with it if the
// runtime has not written yet.
type renderControl struct {
	mu       sync.Mutex
	status   int
	location string
}

// observe records err when it is a valid status or redirect stop and no
// stop came before it. A hand-built stop that fails the checks in
// [Redirect] or [Status] is ignored.
func (c *renderControl) observe(err error) {
	if err == nil {
		return
	}
	status, location := 0, ""
	var re *RedirectError
	var se *StatusError
	switch {
	case errors.As(err, &re):
		if re.validate() != nil {
			return
		}
		status, location = http.StatusFound, re.Location
	case errors.As(err, &se):
		if se.validate() != nil {
			return
		}
		status = se.Code
	default:
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.status == 0 {
		c.status, c.location = status, location
	}
}

func (c *renderControl) get() (status int, location string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.status, c.location
}
