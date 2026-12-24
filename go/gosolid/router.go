package gosolid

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
var ErrMissingParam = errors.New("gosolid[GS816]: data input references a missing param")

// RouteMatch is the result of matching one path. It shares no maps,
// slices or bytes with the [Matcher] that returned it, so changing it
// doesn't change later matches.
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
	//
	// The App reads the levels of a route with layouts from the order of
	// the meta keys in its routes.json. A [Matcher] from [NewMatcher] knows
	// only the levels [LayoutMeta] gives it, and takes Route.Meta as one.
	MetaOrder []string
	// Data lists the route's data descriptors, its layouts' included, sorted
	// by key, with every {"$param": name} in their inputs replaced by the
	// matched value and every {"$search": name} by the query's value.
	Data []ResolvedData
}

// ResolvedData is a data descriptor whose input is ready to send to the
// capability.
type ResolvedData struct {
	Key        string
	Capability string
	// Input is nil when the descriptor has no input.
	Input json.RawMessage
	// Optional keeps a failure of the key on its own data read, without
	// failing the page. The not-found route's page keys always are.
	Optional bool
}

// Matcher matches request paths against a route manifest. It is safe for
// concurrent use. Build one with [NewMatcher].
type Matcher struct {
	mux      *http.ServeMux
	routes   []compiledRoute
	notFound *compiledRoute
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
	optional   bool
}

// MatcherOption configures a [Matcher].
type MatcherOption func(*matcherConfig)

type matcherConfig struct {
	layoutMeta map[string]map[string]json.RawMessage
	metaKeys   [][]string // by route index; see withMetaKeys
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
// Use "{name...}" for a catch-all. A route with OptionalSplat also matches
// its path without the catch-all, with the param set to "". Two routes that
// ServeMux would consider conflicting are an error.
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
	for i, entry := range m.Routes {
		var fileKeys []string
		if i < len(cfg.metaKeys) {
			fileKeys = cfg.metaKeys[i]
		}
		cr, err := compileRoute(entry, cfg.layoutMeta, fileKeys)
		if err != nil {
			return nil, err
		}
		if entry.ID == NotFoundRouteID {
			if _, err := cr.match(map[string]string{}, nil); err != nil {
				return nil, fmt.Errorf("route %q: %w", entry.ID, err)
			}
			// The page already says not found; its own data can't fail it.
			for i := range cr.data {
				if level, _, err := parseDataKey(cr.data[i].key); err == nil && level < 0 {
					cr.data[i].optional = true
				}
			}
			mx.notFound = &cr
			continue
		}
		patterns, err := entry.patterns()
		if err != nil {
			return nil, fmt.Errorf("route %q: %w", entry.ID, err)
		}
		idx := len(mx.routes)
		mx.routes = append(mx.routes, cr)
		for _, p := range patterns {
			if err := registerPattern(mx.mux, p, captureHandler(idx)); err != nil {
				return nil, fmt.Errorf("route %q: %w", entry.ID, err)
			}
		}
	}
	return mx, nil
}

func compileRoute(entry RouteEntry, layoutMeta map[string]map[string]json.RawMessage, fileKeys []string) (compiledRoute, error) {
	cr := compiledRoute{entry: entry, meta: map[string]json.RawMessage{}}
	addLevel := func(level map[string]json.RawMessage, order []string) {
		for _, name := range order {
			if _, seen := cr.meta[name]; !seen {
				cr.metaOrder = append(cr.metaOrder, name)
			}
			cr.meta[name] = level[name]
		}
	}
	for _, l := range entry.Layouts {
		addLevel(layoutMeta[l], slices.Sorted(maps.Keys(layoutMeta[l])))
	}
	addLevel(entry.Meta, metaOrder(&entry, fileKeys))
	for _, key := range slices.Sorted(maps.Keys(entry.Data)) {
		d := entry.Data[key]
		t := dataTemplate{key: key, capability: d.Capability, optional: d.Optional}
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
// ok == false and a nil error. A data input that refers to a param the match
// lacks gives an error wrapping [ErrMissingParam].
//
// A trailing slash is dropped, as the client router does: "/machines/m1/"
// matches "/machines/{id}" with id "m1". It stays when a route's own path
// ends in "/", and when nothing matches without it, such as "/docs/" for a
// route at "/docs/{path...}".
//
// Every {"$search": name} in the route's data binds to "". Use
// [Matcher.MatchQuery] to bind them to a request's query.
//
// A nil *Matcher matches nothing.
func (mx *Matcher) Match(rawPath string) (RouteMatch, bool, error) {
	return mx.MatchQuery(rawPath, nil)
}

// MatchQuery is [Matcher.Match] with the query of the request, which fills
// every {"$search": name} in the route's data inputs with query.Get(name).
func (mx *Matcher) MatchQuery(rawPath string, query url.Values) (RouteMatch, bool, error) {
	clean, err := ValidatePath(rawPath)
	if err != nil {
		return RouteMatch{}, false, err
	}
	if mx == nil {
		return RouteMatch{}, false, nil
	}
	idx, req, err := mx.find(mx.canonical(clean))
	if err != nil {
		return RouteMatch{}, false, fmt.Errorf("%w: %q: %w", ErrBadPath, rawPath, err)
	}
	if idx < 0 {
		return RouteMatch{}, false, nil
	}
	cr := &mx.routes[idx]
	params := make(map[string]string, len(cr.entry.Params))
	for _, name := range cr.entry.Params {
		params[name] = req.PathValue(name)
	}
	rm, err := cr.match(params, query)
	if err != nil {
		return RouteMatch{}, false, fmt.Errorf("route %q: %w", cr.entry.ID, err)
	}
	return rm, true, nil
}

// canonical returns clean, a path [ValidatePath] returned, without its
// trailing slash. It returns clean itself when the matching route's own path
// ends in "/" or when no route matches without the slash.
func (mx *Matcher) canonical(clean string) string {
	if mx == nil || clean == "/" || !strings.HasSuffix(clean, "/") {
		return clean
	}
	if idx, _, err := mx.find(clean); err == nil && idx >= 0 && strings.HasSuffix(muxPattern(mx.routes[idx].entry.Path), "/{$}") {
		return clean
	}
	trimmed := strings.TrimSuffix(clean, "/")
	if idx, _, err := mx.find(trimmed); err == nil && idx >= 0 {
		return trimmed
	}
	return clean
}

// find returns the index of the route that clean, a path [ValidatePath]
// returned, matches, and the request ServeMux filled with its path values.
// The index is -1 when no route matches.
func (mx *Matcher) find(clean string) (int, *http.Request, error) {
	u, err := url.Parse(clean)
	if err != nil {
		return -1, nil, err
	}
	c := &capture{idx: -1}
	req := (&http.Request{Method: http.MethodGet, URL: u, Header: http.Header{}, Host: "gosolid"}).
		WithContext(context.WithValue(context.Background(), captureKey{}, c))
	mx.mux.ServeHTTP(discardWriter{}, req)
	// c.idx stays -1 on no route, or when ServeMux wanted to redirect to
	// another path.
	return c.idx, c.req, nil
}

// ParentPath returns the path of the nearest page above rawPath, an
// escaped URL path as [Matcher.Match] takes it. It drops the last segment
// of rawPath, then the one before, and returns the first of those
// prefixes that a route other than rawPath's own matches, or "" when none
// does. "/" is the last prefix tried, and the parent of "/" is "".
//
// The prefixes keep rawPath's escaped segments as they are, so the parent
// of "/projects/a%20b/edit" is "/projects/a%20b" when "/projects/{id}"
// is a route. A trailing slash on rawPath is ignored. A prefix that only
// matches with a trailing slash, such as "/settings/" for a route at
// "/settings/", comes back with it.
//
// A catch-all route is a page at every path it matches, but it is never
// its own parent: for "/docs/a/b" matched by "/docs/{slug...}", the parent
// skips "/docs/a" and, when the catch-all is optional, "/docs". rawPath
// doesn't have to match a route itself. An unsafe rawPath, one that
// [ValidatePath] rejects, gives "".
//
// A nil *Matcher returns "".
func (mx *Matcher) ParentPath(rawPath string) string {
	clean, err := ValidatePath(rawPath)
	if err != nil || mx == nil {
		return ""
	}
	self, _, err := mx.find(mx.canonical(clean))
	if err != nil {
		return ""
	}
	return mx.parentOf(clean, self)
}

// parentOf walks up clean, a path ValidatePath returned, and returns the
// first prefix a route other than routes[self] matches.
func (mx *Matcher) parentOf(clean string, self int) string {
	p := strings.TrimSuffix(clean, "/")
	for p != "" {
		p = p[:strings.LastIndexByte(p, '/')]
		cands := []string{p, p + "/"}
		if p == "" {
			cands = []string{"/"}
		}
		for _, cand := range cands {
			if idx, _, err := mx.find(cand); err == nil && idx >= 0 && idx != self {
				return cand
			}
		}
	}
	return ""
}

// NotFound returns the route with ID [NotFoundRouteID], if the manifest has
// one, with its meta merged and data resolved. It has no params, and its
// {"$search": name} inputs bind to "".
func (mx *Matcher) NotFound() (RouteMatch, bool) {
	return mx.NotFoundQuery(nil)
}

// NotFoundQuery is [Matcher.NotFound] with the query of the request, which
// fills every {"$search": name} in the route's data inputs.
func (mx *Matcher) NotFoundQuery(query url.Values) (RouteMatch, bool) {
	if mx == nil || mx.notFound == nil {
		return RouteMatch{}, false
	}
	// NewMatcher bound it once already, and a route without params can't
	// fail to bind.
	rm, err := mx.notFound.match(map[string]string{}, query)
	return rm, err == nil
}

// notFoundData returns the data of the not-found page alone, without its
// layouts', under keys that start with [notFoundPrefix]. The page shows
// inside another route's layouts when a required key of that route finds
// nothing.
func (mx *Matcher) notFoundData(query url.Values) []ResolvedData {
	if mx == nil || mx.notFound == nil || len(mx.notFound.data) == 0 {
		return nil
	}
	rm, ok := mx.NotFoundQuery(query)
	if !ok {
		return nil
	}
	var out []ResolvedData
	for _, d := range rm.Data {
		if level, _, err := parseDataKey(d.Key); err == nil && level < 0 {
			d.Key = notFoundPrefix + d.Key
			out = append(out, d)
		}
	}
	return out
}

func (cr *compiledRoute) match(params map[string]string, query url.Values) (RouteMatch, error) {
	rm := RouteMatch{
		Route:     cloneEntry(cr.entry),
		Params:    params,
		Meta:      cloneMeta(cr.meta),
		MetaOrder: slices.Clone(cr.metaOrder),
		Data:      make([]ResolvedData, 0, len(cr.data)),
	}
	for _, t := range cr.data {
		rd := ResolvedData{Key: t.key, Capability: t.capability, Optional: t.optional}
		if t.hasInput {
			v, err := bindRefs(t.input, params, query)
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

// cloneEntry returns a copy of e that shares no maps, slices or
// RawMessage bytes with it, so a caller that changes a match can't change
// the matcher.
func cloneEntry(e RouteEntry) RouteEntry {
	e.Params = slices.Clone(e.Params)
	e.Layouts = slices.Clone(e.Layouts)
	e.Meta = cloneMeta(e.Meta)
	if e.Data != nil {
		data := make(map[string]DataDescriptor, len(e.Data))
		for k, d := range e.Data {
			d.Input = bytes.Clone(d.Input)
			data[k] = d
		}
		e.Data = data
	}
	return e
}

// cloneMeta returns a copy of m with every value's bytes copied too.
func cloneMeta(m map[string]json.RawMessage) map[string]json.RawMessage {
	if m == nil {
		return nil
	}
	out := make(map[string]json.RawMessage, len(m))
	for k, v := range m {
		out[k] = bytes.Clone(v)
	}
	return out
}

// bindRefs returns a copy of the input template v with every
// {"$param": name} object replaced by params[name] and every
// {"$search": name} by query.Get(name).
func bindRefs(v any, params map[string]string, query url.Values) (any, error) {
	switch t := v.(type) {
	case map[string]any:
		if name, ok := refName(t, "$param"); ok {
			val, found := params[name]
			if !found {
				return nil, fmt.Errorf("%w: %q", ErrMissingParam, name)
			}
			return val, nil
		}
		if name, ok := refName(t, "$search"); ok {
			return query.Get(name), nil
		}
		out := make(map[string]any, len(t))
		for k, child := range t {
			b, err := bindRefs(child, params, query)
			if err != nil {
				return nil, err
			}
			out[k] = b
		}
		return out, nil
	case []any:
		out := make([]any, len(t))
		for i, child := range t {
			b, err := bindRefs(child, params, query)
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

// refName reports whether obj is a {kind: name} reference, where kind is
// "$param" or "$search".
func refName(obj map[string]any, kind string) (string, bool) {
	ref, ok := obj[kind]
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
	// Matched is false when no route matched View.Path. Match is then the
	// not-found route, or zero without one.
	Matched bool
	Match   RouteMatch
	// notFound is the data of the not-found page, for when it takes the
	// place of a matched route. See [Matcher.notFoundData].
	notFound []ResolvedData
	// notFoundRoute is that page's route, whose middlewares then run. It is
	// zero without one, or when Match is already that route.
	notFoundRoute RouteMatch
}

// MatchViews matches every view in order, binding its Search to query
// references. With no explicit Search, only views on reqPath inherit query.
// Unmatched views use the not-found route with the same query rules.
func MatchViews(mx *Matcher, views []ViewRequest, reqPath string, query url.Values) ([]ViewMatch, error) {
	out := make([]ViewMatch, 0, len(views))
	for _, v := range views {
		var q url.Values
		if v.Search != nil {
			q, _ = url.ParseQuery(strings.TrimPrefix(*v.Search, "?"))
		} else if v.Path == reqPath {
			q = query
		}
		rm, ok, err := mx.MatchQuery(v.Path, q)
		if err != nil {
			return nil, fmt.Errorf("view %q: %w", v.Name, err)
		}
		vm := ViewMatch{View: v, Matched: ok, Match: rm}
		if ok {
			vm.notFound = mx.notFoundData(q)
			vm.notFoundRoute, _ = mx.NotFoundQuery(q)
		} else {
			vm.Match, _ = mx.NotFoundQuery(q)
		}
		out = append(out, vm)
	}
	return out, nil
}
