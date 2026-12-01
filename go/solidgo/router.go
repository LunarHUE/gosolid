package solidgo

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"net/url"
	"slices"
	"strings"
)

// NotFoundRouteID is the ID of the optional fallback route. A route with
// this ID is never matched by path; [Matcher.NotFound] returns it.
const NotFoundRouteID = "not-found"

// ErrMissingParam means a data input refers to a param the match didn't
// fill. Test with errors.Is.
var ErrMissingParam = errors.New("solidgo: data input references a missing param")

// RouteMatch is the result of matching one path.
type RouteMatch struct {
	// Route is the matched entry.
	Route RouteEntry
	// Params holds the value of each wildcard in Route.Path, unescaped. It
	// is never nil.
	Params map[string]string
	// Meta is the effective meta of the route: the meta of each layout in
	// Route.Layouts, outermost first, then the route's own, with a later
	// entry replacing an earlier one under the same key. It is never nil.
	Meta map[string]json.RawMessage
	// MetaOrder lists the keys of Meta in the order their middlewares run:
	// keys from outer layouts first, alphabetical within one level. A key
	// keeps the position where it first appeared even when a later level
	// overrides its rule.
	MetaOrder []string
	// Data lists the route's data descriptors sorted by key, with every
	// {"$param": name} in their inputs replaced by the matched value.
	Data []ResolvedData
}

// ResolvedData is a data descriptor whose input is ready to send to the
// capability.
type ResolvedData struct {
	Key        string
	Capability string
	// Input is nil when the descriptor has no input.
	Input json.RawMessage
}

// Matcher matches request paths against a route manifest. It is safe for
// concurrent use. Build one with [NewMatcher].
type Matcher struct {
	mux      *http.ServeMux
	routes   []compiledRoute
	notFound *RouteMatch
}

type compiledRoute struct {
	entry     RouteEntry
	meta      map[string]json.RawMessage
	metaOrder []string
	data      []dataTemplate
}

type dataTemplate struct {
	key        string
	capability string
	input      any // decoded with UseNumber; nil when there is no input
	hasInput   bool
}

// MatcherOption configures a [Matcher].
type MatcherOption func(*matcherConfig)

type matcherConfig struct {
	layoutMeta map[string]map[string]json.RawMessage
}

// LayoutMeta gives the layout file layout (as written in a route's Layouts)
// the meta rules it applies to every route it wraps. A route's own meta
// overrides its layouts', and an inner layout overrides an outer one.
func LayoutMeta(layout string, meta map[string]json.RawMessage) MatcherOption {
	return func(c *matcherConfig) {
		if c.layoutMeta == nil {
			c.layoutMeta = map[string]map[string]json.RawMessage{}
		}
		c.layoutMeta[layout] = meta
	}
}

// NewMatcher validates m and compiles it. Paths follow [http.ServeMux]
// pattern syntax with one change: a path ending in "/" matches only itself,
// as if it ended in "{$}", so "/" is the index page and not a catch-all.
// Use "{name...}" for a catch-all. Two routes that ServeMux would consider
// conflicting are an error.
func NewMatcher(m RouteManifest, opts ...MatcherOption) (*Matcher, error) {
	if err := m.Validate(); err != nil {
		return nil, fmt.Errorf("routes.json: %w", err)
	}
	var cfg matcherConfig
	for _, opt := range opts {
		opt(&cfg)
	}
	for layout, meta := range cfg.layoutMeta {
		for name := range meta {
			if !validName(name) {
				return nil, fmt.Errorf("layout %q: invalid meta key %q", layout, name)
			}
		}
	}

	mx := &Matcher{mux: http.NewServeMux()}
	for _, entry := range m.Routes {
		cr, err := compileRoute(entry, cfg.layoutMeta)
		if err != nil {
			return nil, err
		}
		if entry.ID == NotFoundRouteID {
			rm, err := cr.match(map[string]string{})
			if err != nil {
				return nil, fmt.Errorf("route %q: %w", entry.ID, err)
			}
			mx.notFound = &rm
			continue
		}
		idx := len(mx.routes)
		mx.routes = append(mx.routes, cr)
		if err := registerPattern(mx.mux, entry.Path, captureHandler(idx)); err != nil {
			return nil, fmt.Errorf("route %q: %w", entry.ID, err)
		}
	}
	return mx, nil
}

func compileRoute(entry RouteEntry, layoutMeta map[string]map[string]json.RawMessage) (compiledRoute, error) {
	cr := compiledRoute{entry: entry, meta: map[string]json.RawMessage{}}
	levels := make([]map[string]json.RawMessage, 0, len(entry.Layouts)+1)
	for _, l := range entry.Layouts {
		levels = append(levels, layoutMeta[l])
	}
	levels = append(levels, entry.Meta)
	for _, level := range levels {
		for _, name := range slices.Sorted(maps.Keys(level)) {
			if _, seen := cr.meta[name]; !seen {
				cr.metaOrder = append(cr.metaOrder, name)
			}
			cr.meta[name] = level[name]
		}
	}
	for _, key := range slices.Sorted(maps.Keys(entry.Data)) {
		d := entry.Data[key]
		t := dataTemplate{key: key, capability: d.Capability}
		if len(bytes.TrimSpace(d.Input)) > 0 {
			dec := json.NewDecoder(bytes.NewReader(d.Input))
			dec.UseNumber()
			if err := dec.Decode(&t.input); err != nil {
				return cr, fmt.Errorf("route %q: data %q: input: %w", entry.ID, key, err)
			}
			t.hasInput = true
		}
		cr.data = append(cr.data, t)
	}
	return cr, nil
}

// Match matches rawPath, the escaped form of a URL path such as
// r.URL.EscapedPath() or the path parameter of /_data after query decoding.
// Don't pass r.URL.Path: it is already unescaped, so a literal "%" in it
// would be unescaped a second time.
//
// Match runs rawPath through [ValidatePath] first and returns its error,
// wrapping [ErrBadPath], for an unsafe path. A path no route matches gives
// ok == false and a nil error. The match is exact: "/machines/m1/" does not
// match "/machines/{id}". A data input that refers to a param the match
// lacks gives an error wrapping [ErrMissingParam].
//
// A nil *Matcher matches nothing.
func (mx *Matcher) Match(rawPath string) (RouteMatch, bool, error) {
	clean, err := ValidatePath(rawPath)
	if err != nil {
		return RouteMatch{}, false, err
	}
	if mx == nil {
		return RouteMatch{}, false, nil
	}
	u, err := url.Parse(clean)
	if err != nil {
		return RouteMatch{}, false, fmt.Errorf("%w: %q: %w", ErrBadPath, rawPath, err)
	}
	c := &capture{idx: -1}
	req := (&http.Request{Method: http.MethodGet, URL: u, Header: http.Header{}, Host: "solidgo"}).
		WithContext(context.WithValue(context.Background(), captureKey{}, c))
	mx.mux.ServeHTTP(discardWriter{}, req)
	if c.idx < 0 {
		// No route, or ServeMux wanted to redirect to another path.
		return RouteMatch{}, false, nil
	}
	cr := &mx.routes[c.idx]
	params := make(map[string]string, len(cr.entry.Params))
	for _, name := range cr.entry.Params {
		params[name] = c.req.PathValue(name)
	}
	rm, err := cr.match(params)
	if err != nil {
		return RouteMatch{}, false, fmt.Errorf("route %q: %w", cr.entry.ID, err)
	}
	return rm, true, nil
}

// routeCount returns how many routes mx has, the not-found route included.
func (mx *Matcher) routeCount() int {
	if mx == nil {
		return 0
	}
	n := len(mx.routes)
	if mx.notFound != nil {
		n++
	}
	return n
}

// NotFound returns the route with ID [NotFoundRouteID], if the manifest has
// one, with its meta merged and data resolved. It has no params.
func (mx *Matcher) NotFound() (RouteMatch, bool) {
	if mx == nil || mx.notFound == nil {
		return RouteMatch{}, false
	}
	rm := *mx.notFound
	rm.Params = map[string]string{}
	rm.Meta = maps.Clone(rm.Meta)
	rm.MetaOrder = slices.Clone(rm.MetaOrder)
	rm.Data = slices.Clone(rm.Data)
	return rm, true
}

func (cr *compiledRoute) match(params map[string]string) (RouteMatch, error) {
	rm := RouteMatch{
		Route:     cr.entry,
		Params:    params,
		Meta:      maps.Clone(cr.meta),
		MetaOrder: slices.Clone(cr.metaOrder),
		Data:      make([]ResolvedData, 0, len(cr.data)),
	}
	for _, t := range cr.data {
		rd := ResolvedData{Key: t.key, Capability: t.capability}
		if t.hasInput {
			v, err := bindParams(t.input, params)
			if err != nil {
				return RouteMatch{}, fmt.Errorf("data %q: %w", t.key, err)
			}
			if rd.Input, err = json.Marshal(v); err != nil {
				return RouteMatch{}, fmt.Errorf("data %q: %w", t.key, err)
			}
		}
		rm.Data = append(rm.Data, rd)
	}
	return rm, nil
}

// bindParams returns a copy of the input template v with every
// {"$param": name} object replaced by params[name].
func bindParams(v any, params map[string]string) (any, error) {
	switch t := v.(type) {
	case map[string]any:
		if name, ok := paramRefName(t); ok {
			val, found := params[name]
			if !found {
				return nil, fmt.Errorf("%w: %q", ErrMissingParam, name)
			}
			return val, nil
		}
		out := make(map[string]any, len(t))
		for k, child := range t {
			b, err := bindParams(child, params)
			if err != nil {
				return nil, err
			}
			out[k] = b
		}
		return out, nil
	case []any:
		out := make([]any, len(t))
		for i, child := range t {
			b, err := bindParams(child, params)
			if err != nil {
				return nil, err
			}
			out[i] = b
		}
		return out, nil
	default:
		return v, nil
	}
}

// paramRefName reports whether obj is a {"$param": name} reference.
func paramRefName(obj map[string]any) (string, bool) {
	ref, ok := obj["$param"]
	if !ok || len(obj) != 1 {
		return "", false
	}
	name, _ := ref.(string)
	return name, true
}

// muxPattern turns a manifest path into the ServeMux pattern the matcher
// registers. A trailing "/" gets "{$}" so it matches only itself.
func muxPattern(path string) string {
	if strings.HasSuffix(path, "/") {
		return path + "{$}"
	}
	return path
}

type captureKey struct{}

// capture receives the route index and the request ServeMux filled with
// path values.
type capture struct {
	idx int
	req *http.Request
}

func captureHandler(idx int) http.Handler {
	return http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		if c, ok := r.Context().Value(captureKey{}).(*capture); ok {
			c.idx = idx
			c.req = r
		}
	})
}

// discardWriter absorbs the 404s and redirects ServeMux writes on a miss.
type discardWriter struct{}

func (discardWriter) Header() http.Header         { return http.Header{} }
func (discardWriter) Write(p []byte) (int, error) { return len(p), nil }
func (discardWriter) WriteHeader(int)             {}

// ViewMatch is one view and the route its path matched.
type ViewMatch struct {
	View ViewRequest
	// Matched is false when no route matched View.Path; Match is then zero.
	Matched bool
	Match   RouteMatch
}

// MatchViews matches every view's path with mx, in order. It fails on the
// first view whose path is unsafe or whose data can't be bound.
func MatchViews(mx *Matcher, views []ViewRequest) ([]ViewMatch, error) {
	out := make([]ViewMatch, 0, len(views))
	for _, v := range views {
		rm, ok, err := mx.Match(v.Path)
		if err != nil {
			return nil, fmt.Errorf("view %q: %w", v.Name, err)
		}
		out = append(out, ViewMatch{View: v, Matched: ok, Match: rm})
	}
	return out, nil
}
