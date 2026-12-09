//go:build gosolid_dev

package gosolid

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"
)

// devRuntimes holds the Runtimes dev mode built for the dev server's
// current SSR revision, one per set of routes a render shows. Each one
// runs a bundle that holds only those routes and the not-found route, so
// the dev server builds and QuickJS loads only what the page needs.
type devRuntimes struct {
	mu      sync.Mutex
	rev     string                      // the SSR revision the entries are for
	entries map[string]*devRuntimeEntry // by routeKey
	closed  bool                        // set by App.Close
}

// devRuntimeEntry is one set of routes' Runtime, built or being built.
// slot, err and done are written under devRuntimes.mu before ready closes,
// and read without it once ready is closed.
type devRuntimeEntry struct {
	ready chan struct{}
	done  bool
	slot  *runtimeSlot
	err   error
}

// routeKey names the routes in ids, which must be sorted and unique. An
// empty key stands for every route.
func routeKey(ids []string) string { return strings.Join(ids, "\n") }

// renderRouteIDs returns the IDs of the routes matches render, sorted and
// each once.
func renderRouteIDs(matches []ViewMatch) []string {
	ids := make([]string, 0, len(matches))
	for i := range matches {
		if id := matches[i].Match.Route.ID; id != "" {
			ids = append(ids, id)
		}
	}
	slices.Sort(ids)
	return slices.Compact(ids)
}

// renderRuntime returns the Runtime that renders matches and a
// func to call when the render is done. In dev mode with a
// [RuntimeFactory] that is the Runtime for exactly their routes, built on
// first use; the time spent waiting for it counts as the request's Compile
// time. Otherwise it is the active Runtime, nil when none is set.
func (a *App) renderRuntime(ctx context.Context, t *requestTrace, matches []ViewMatch) (Runtime, func(), error) {
	d := a.dev
	if d == nil || d.factory == nil {
		rt, release := a.acquireRuntime()
		return rt, release, nil
	}
	start := time.Now()
	rt, release, err := d.runtime(ctx, renderRouteIDs(matches))
	took := time.Since(start)
	t.update(func(ev *RequestEvent) { ev.Compile += took })
	return rt, release, err
}

// advance makes rev the current SSR revision. Runtimes built for an older
// one are retired once their renders finish, and every set of routes is
// built again on its next render.
func (d *devServer) advance(rev string) {
	r := &d.rts
	r.mu.Lock()
	if r.closed || r.rev == rev {
		r.mu.Unlock()
		return
	}
	r.rev = rev
	old := r.takeBuilt()
	r.mu.Unlock()
	for _, s := range old {
		go d.retire(s)
	}
}

// closeRuntimes retires every Runtime dev mode built, waiting for their
// renders, and stops new ones from being handed out. A build still running
// retires its Runtime itself when it finishes.
func (d *devServer) closeRuntimes() error {
	r := &d.rts
	r.mu.Lock()
	if r.closed {
		r.mu.Unlock()
		return nil
	}
	r.closed = true
	old := r.takeBuilt()
	r.mu.Unlock()
	var errs []error
	for _, s := range old {
		errs = append(errs, s.retire())
	}
	return errors.Join(errs...)
}

// takeBuilt empties the entries and returns the slots of those whose
// build had finished. A build that hasn't finished sees it is no longer
// current and retires its own slot. It runs with r.mu held.
func (r *devRuntimes) takeBuilt() []*runtimeSlot {
	var built []*runtimeSlot
	for _, e := range r.entries {
		if e.done && e.slot != nil {
			built = append(built, e.slot)
		}
	}
	r.entries = nil
	return built
}

func (d *devServer) retire(s *runtimeSlot) {
	if err := s.retire(); err != nil {
		d.app.logger.Warn("gosolid: closing replaced runtime", "err", err)
	}
}

// runtime returns the Runtime for the routes in ids, building it when the
// current revision has none. Requests for the same routes share one build;
// other routes build at the same time. It returns a nil Runtime after
// App.Close.
func (d *devServer) runtime(ctx context.Context, ids []string) (Runtime, func(), error) {
	key := routeKey(ids)
	r := &d.rts
	for {
		r.mu.Lock()
		if r.closed {
			r.mu.Unlock()
			return nil, func() {}, nil
		}
		e := r.entries[key]
		if e == nil {
			e = &devRuntimeEntry{ready: make(chan struct{})}
			if r.entries == nil {
				r.entries = map[string]*devRuntimeEntry{}
			}
			r.entries[key] = e
			go d.build(key, ids, e)
		}
		r.mu.Unlock()
		select {
		case <-e.ready:
		case <-ctx.Done():
			return nil, func() {}, ctx.Err()
		}
		if e.err != nil {
			return nil, func() {}, e.err
		}
		s := e.slot
		s.mu.RLock()
		if !s.closed {
			return s.rt, s.mu.RUnlock, nil
		}
		// A newer revision retired it since: build that one's.
		s.mu.RUnlock()
	}
}

// build fetches the bundle for ids, runs the factory on it and settles e.
// It doesn't use a request's context, since other requests may wait on it.
// A failed build isn't kept, so the next request tries again.
func (d *devServer) build(key string, ids []string, e *devRuntimeEntry) {
	ctx, cancel := context.WithTimeout(context.Background(), devFetchTimeout)
	defer cancel()
	start := time.Now()
	rt, err := d.buildRuntime(ctx, ids)
	took := time.Since(start)

	r := &d.rts
	r.mu.Lock()
	current := !r.closed && r.entries[key] == e
	if err == nil {
		e.slot = &runtimeSlot{rt: rt, owned: true}
	}
	e.err = err
	e.done = true
	if err != nil && current {
		delete(r.entries, key)
	}
	r.mu.Unlock()
	close(e.ready)

	if err != nil {
		return
	}
	if !current {
		// Retired or closed while it was building. Requests already waiting
		// may still render on it; retire waits for them.
		go d.retire(e.slot)
		return
	}
	d.app.logger.LogAttrs(ctx, slog.LevelInfo, SSRReadyMessage,
		slog.String("route", strings.Join(ids, " ")), slog.Int("routes", len(ids)), slog.Float64("ms", ms(took)))
}

// buildRuntime fetches the dev server's bundle for ids, every route when
// ids is empty, and runs the factory on it.
func (d *devServer) buildRuntime(ctx context.Context, ids []string) (Runtime, error) {
	path := DevSSRPath
	if len(ids) > 0 {
		path += "?" + url.Values{"route": ids}.Encode()
	}
	bundle, status, _, err := d.get(ctx, path, "")
	if err != nil {
		return nil, err
	}
	if status != http.StatusOK {
		return nil, fmt.Errorf("%s: status %d%s", DevSSRPath, status, devErrorText(bundle))
	}
	rt, err := d.factory(RuntimeConfig{Bundle: bundle, Logger: d.app.logger})
	if err != nil {
		err = d.app.symbolicateError(ctx, err, ids)
		// A browser global read while the bundle loads fails here, not in a render.
		if d, ok := DiagnoseRenderError(err); ok {
			return nil, fmt.Errorf("%s: build runtime: %w (gosolid[%s]: %s)", DevSSRPath, err, d.Code, d.Hint)
		}
		return nil, fmt.Errorf("%s: build runtime: %w", DevSSRPath, err)
	}
	if rt == nil {
		return nil, fmt.Errorf("%s: the runtime factory returned no runtime", DevSSRPath)
	}
	return rt, nil
}

// devErrorText returns ": " and the error the dev server put in body, a
// JSON {"error": ...} object, or "" when there is none.
func devErrorText(body []byte) string {
	var v struct {
		Error string `json:"error"`
	}
	if json.Unmarshal(body, &v) != nil || v.Error == "" {
		return ""
	}
	return ": " + v.Error
}
