// Package gosolidtest provides cgo-free helpers for smoke-testing GoSolid SSR
// bundles inside an app's own `go test` suite.
package gosolidtest

import (
	"context"
	"encoding/json"
	"fmt"
	"io/fs"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/lunarhue/gosolid/go/gosolid"
)

// Recorder captures server-side render errors observed through
// [gosolid.WithRequestObserver] so [Recorder.SSR] can report the underlying
// QuickJS error and [gosolid.DiagnoseRenderError] hint when a route fails.
type Recorder struct {
	mu   sync.Mutex
	errs map[string]error
}

// NewRecorder returns a Recorder ready to attach to a [gosolid.App] via
// [Recorder.Option].
func NewRecorder() *Recorder {
	return &Recorder{errs: make(map[string]error)}
}

// Option returns a [gosolid.Option] that records request errors by path.
func (r *Recorder) Option() gosolid.Option {
	return gosolid.WithRequestObserver(func(_ context.Context, ev gosolid.RequestEvent) {
		if ev.Err == nil {
			return
		}
		r.mu.Lock()
		r.errs[ev.Path] = ev.Err
		r.mu.Unlock()
	})
}

func (r *Recorder) takeError(path string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	err := r.errs[path]
	delete(r.errs, path)
	return err
}

// SSR sends a GET request for each path through app and fails t if any route
// returns 5xx, omits a closing </html> tag on a 200 HTML response, or records
// a render error. When [gosolid.DiagnoseRenderError] recognizes the failure,
// the test output includes its error code and remediation hint.
func (r *Recorder) SSR(t testing.TB, app *gosolid.App, paths ...string) {
	t.Helper()
	for _, p := range paths {
		req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, p, http.NoBody)
		rec := httptest.NewRecorder()
		app.ServeHTTP(rec, req)
		recordedErr := r.takeError(req.URL.EscapedPath())

		if rec.Code >= http.StatusInternalServerError || recordedErr != nil {
			var b strings.Builder
			fmt.Fprintf(&b, "SSR %s failed (status %d)", p, rec.Code)
			if recordedErr != nil {
				fmt.Fprintf(&b, ": %v", recordedErr)
				if d, ok := gosolid.DiagnoseRenderError(recordedErr); ok {
					fmt.Fprintf(&b, "\n  gosolid[%s]: %s", d.Code, d.Hint)
				}
			}
			t.Error(b.String())
			continue
		}
		// Redirects (3xx) or deliberate 4xx middleware responses don't emit an
		// HTML shell, so only check </html> on 200 HTML responses.
		if rec.Code == http.StatusOK && strings.Contains(rec.Header().Get("Content-Type"), "text/html") {
			if !strings.Contains(strings.ToLower(rec.Body.String()), "</html>") {
				t.Errorf("SSR %s returned 200 HTML without closing </html> tag", p)
			}
		}
	}
}

func unwrapDist(dist fs.FS) fs.FS {
	if _, err := fs.Stat(dist, "routes.json"); err == nil {
		return dist
	}
	if _, err := fs.Stat(dist, "ssr.js"); err == nil {
		return dist
	}
	if sub, err := fs.Sub(dist, "dist"); err == nil {
		return sub
	}
	return dist
}

// StaticPaths reads routes.json from dist and returns every route path that
// has no dynamic `{param}` or splat segments, skipping the synthetic
// not-found route.
func StaticPaths(dist fs.FS) ([]string, error) {
	root := unwrapDist(dist)
	raw, err := fs.ReadFile(root, "routes.json")
	if err != nil {
		return nil, fmt.Errorf("gosolidtest: read routes.json: %w", err)
	}
	var manifest struct {
		Routes []struct {
			ID     string   `json:"id"`
			Path   string   `json:"path"`
			Params []string `json:"params"`
		} `json:"routes"`
	}
	if err := json.Unmarshal(raw, &manifest); err != nil {
		return nil, fmt.Errorf("gosolidtest: parse routes.json: %w", err)
	}
	var paths []string
	for _, rt := range manifest.Routes {
		if rt.ID == gosolid.NotFoundRouteID || len(rt.Params) > 0 || strings.ContainsAny(rt.Path, "{}") {
			continue
		}
		paths = append(paths, rt.Path)
	}
	return paths, nil
}

// Boot loads dist's ssr.js into factory and immediately closes the runtime.
// It requires no loaders or database state and catches every import-time SSR
// failure (such as a dependency reading window or process at module scope).
func Boot(t testing.TB, dist fs.FS, factory gosolid.RuntimeFactory) {
	t.Helper()
	root := unwrapDist(dist)
	bundle, err := fs.ReadFile(root, "ssr.js")
	if err != nil {
		t.Fatalf("gosolidtest.Boot: read ssr.js: %v", err)
	}
	rt, err := factory(gosolid.RuntimeConfig{
		Bundle: bundle,
		Logger: slog.New(slog.DiscardHandler),
	})
	if err != nil {
		if d, ok := gosolid.DiagnoseRenderError(err); ok {
			t.Fatalf("gosolidtest.Boot failed: %v\n  gosolid[%s]: %s", err, d.Code, d.Hint)
		}
		t.Fatalf("gosolidtest.Boot failed: %v", err)
	}
	if rt == nil {
		t.Fatal("gosolidtest.Boot: runtime factory returned nil")
	}
	if err := rt.Close(); err != nil {
		t.Errorf("gosolidtest.Boot: close runtime: %v", err)
	}
}
