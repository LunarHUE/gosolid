package gosolid

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"unicode"
)

// The types in this file mirror the shared fixtures in the repo's contract/
// directory, which the TypeScript packages test against too. Change both
// sides together.

// ManifestVersion is the routes.json format version this package reads.
const ManifestVersion = 1

// RouteManifest is routes.json as the Vite plugin writes it.
type RouteManifest struct {
	Version int          `json:"version"`
	Routes  []RouteEntry `json:"routes"`
}

// RouteEntry is one page route.
type RouteEntry struct {
	// ID is unique and stable across builds.
	ID string `json:"id"`
	// Path uses net/http pattern syntax: "/machines/{id}", "/docs/{rest...}".
	Path string `json:"path"`
	// Params names every wildcard in Path, in order.
	Params []string `json:"params"`
	// OptionalSplat marks a route that ends in an optional catch-all, the
	// file route [[...name]]. Path ends in "{name...}", and the route also
	// matches Path without that segment, "/docs" for "/docs/{name...}" or
	// "/" for "/{name...}", with the param set to "".
	OptionalSplat bool `json:"optionalSplat,omitempty"`
	// Module is the page file relative to the app root.
	Module string `json:"module"`
	// Layouts lists the layout files wrapping the page, outermost first.
	Layouts []string `json:"layouts"`
	// Meta maps a middleware name to the rule the route gives it, with the
	// rules of its layouts merged in. In routes.json its keys stand in the
	// order their middlewares run. [ParseRouteManifest] remembers that order
	// for [NewMatcher]; a manifest built or decoded any other way runs them
	// alphabetically.
	Meta map[string]json.RawMessage `json:"meta"`
	// Data maps a key to the capability that loads it. A key of the form
	// "$layout[i].name" belongs to the layout Layouts[i], which gets it as
	// its own data prop "name"; see [LayoutDataKey]. Other keys starting
	// with "$" are reserved.
	Data map[string]DataDescriptor `json:"data"`

	// metaKeys lists the keys of Meta as routes.json orders them. It is nil
	// unless ParseRouteManifest set it, and Meta may have changed since.
	metaKeys []string
}

// objectKeys decodes a JSON object into its keys, in the order they first
// appear.
type objectKeys []string

func (k *objectKeys) UnmarshalJSON(b []byte) error {
	dec := json.NewDecoder(bytes.NewReader(b))
	tok, err := dec.Token()
	if err != nil {
		return err
	}
	if tok != json.Delim('{') {
		return nil
	}
	for dec.More() {
		tok, err := dec.Token()
		if err != nil {
			return err
		}
		if name, ok := tok.(string); ok && !slices.Contains(*k, name) {
			*k = append(*k, name)
		}
		var value json.RawMessage
		if err := dec.Decode(&value); err != nil {
			return err
		}
	}
	return nil
}

// readMetaKeys sets each route's metaKeys from b, the JSON m was decoded
// from.
func (m *RouteManifest) readMetaKeys(b []byte) error {
	var order struct {
		Routes []struct {
			Meta objectKeys `json:"meta"`
		} `json:"routes"`
	}
	if err := json.Unmarshal(b, &order); err != nil {
		return err
	}
	for i := range min(len(m.Routes), len(order.Routes)) {
		m.Routes[i].metaKeys = order.Routes[i].Meta
	}
	return nil
}

// metaOrder returns the keys of r.Meta in the order their middlewares run.
// A route without layouts has one level, so its keys run alphabetically.
// Otherwise the order in routes.json is the only record of which level each
// key came from. Keys that order doesn't name go last, alphabetically.
func (r *RouteEntry) metaOrder() []string {
	names := slices.Sorted(maps.Keys(r.Meta))
	if len(r.Layouts) == 0 || len(r.metaKeys) == 0 {
		return names
	}
	out := make([]string, 0, len(names))
	for _, name := range r.metaKeys {
		if _, ok := r.Meta[name]; ok {
			out = append(out, name)
		}
	}
	for _, name := range names {
		if !slices.Contains(r.metaKeys, name) {
			out = append(out, name)
		}
	}
	return out
}

// DataDescriptor is one entry of a route's data export. In Input, an object
// {"$param": "id"} stands for the matched id param, {"$search": "page"} for
// the first value of the page query param ("" when absent), and any other
// JSON value passes through unchanged.
type DataDescriptor struct {
	Capability string          `json:"capability"`
	Input      json.RawMessage `json:"input,omitempty"`
	// Optional keeps a failure of the key on its own data read. Without it
	// a failed key fails the page: a cold render answers 404 when it found
	// nothing and 500 or the loader's own status otherwise.
	Optional bool `json:"optional,omitempty"`
}

// ParseRouteManifest decodes and checks routes.json. Unknown fields are
// rejected so the Go and TypeScript sides can't drift apart silently.
func ParseRouteManifest(b []byte) (*RouteManifest, error) {
	var m RouteManifest
	if err := decodeStrict(b, &m); err != nil {
		return nil, fmt.Errorf("routes.json: %w", err)
	}
	if err := m.Validate(); err != nil {
		return nil, fmt.Errorf("routes.json: %w", err)
	}
	if err := m.readMetaKeys(b); err != nil {
		return nil, fmt.Errorf("routes.json: %w", err)
	}
	return &m, nil
}

// Validate reports the first problem in m. Two routes whose paths net/http
// would consider conflicting are an error. A path ending in "/" is checked
// as if it ended in "{$}", the way [NewMatcher] treats it.
func (m *RouteManifest) Validate() error {
	if m.Version != ManifestVersion {
		return fmt.Errorf("version %d, want %d", m.Version, ManifestVersion)
	}
	ids := map[string]bool{}
	mux := http.NewServeMux()
	for i := range m.Routes {
		r := &m.Routes[i]
		if r.ID == "" {
			return fmt.Errorf("route %d: empty id", i)
		}
		if ids[r.ID] {
			return fmt.Errorf("route %q: duplicate id", r.ID)
		}
		ids[r.ID] = true
		if r.Module == "" {
			return fmt.Errorf("route %q: empty module", r.ID)
		}
		params, err := pathParams(r.Path)
		if err != nil {
			return fmt.Errorf("route %q: %w", r.ID, err)
		}
		if !slices.Equal(params, r.Params) && (len(params) > 0 || len(r.Params) > 0) {
			return fmt.Errorf("route %q: params %v, but path %q has %v", r.ID, r.Params, r.Path, params)
		}
		patterns, err := r.patterns()
		if err != nil {
			return fmt.Errorf("route %q: %w", r.ID, err)
		}
		for _, p := range patterns {
			if err := registerPattern(mux, p, http.NotFoundHandler()); err != nil {
				return fmt.Errorf("route %q: %w", r.ID, err)
			}
		}
		for name := range r.Meta {
			if !validName(name) {
				return fmt.Errorf("route %q: invalid meta key %q", r.ID, name)
			}
		}
		for key, d := range r.Data {
			if key == "" {
				return fmt.Errorf("route %q: empty data key", r.ID)
			}
			if level, _, err := parseDataKey(key); err != nil {
				return fmt.Errorf("route %q: data %q: %w", r.ID, key, err)
			} else if level >= len(r.Layouts) {
				return fmt.Errorf("route %q: data %q: the route has %d layouts", r.ID, key, len(r.Layouts))
			}
			if !validName(d.Capability) {
				return fmt.Errorf("route %q: data %q: invalid capability name %q", r.ID, key, d.Capability)
			}
			if err := checkRefs(d.Input, params); err != nil {
				return fmt.Errorf("route %q: data %q: %w", r.ID, key, err)
			}
		}
	}
	return nil
}

// Route returns the route with the given ID.
func (m *RouteManifest) Route(id string) (*RouteEntry, bool) {
	for i := range m.Routes {
		if m.Routes[i].ID == id {
			return &m.Routes[i], true
		}
	}
	return nil, false
}

// pathParams returns the wildcard names in a net/http path pattern.
func pathParams(path string) ([]string, error) {
	if !strings.HasPrefix(path, "/") {
		return nil, fmt.Errorf("path %q must start with /", path)
	}
	var names []string
	for seg := range strings.SplitSeq(path, "/") {
		if !strings.HasPrefix(seg, "{") {
			continue
		}
		name := strings.TrimSuffix(strings.TrimSuffix(strings.TrimPrefix(seg, "{"), "}"), "...")
		if name == "$" {
			continue
		}
		if slices.Contains(names, name) {
			return nil, fmt.Errorf("path %q: param %q appears twice", path, name)
		}
		names = append(names, name)
	}
	return names, nil
}

// patterns returns the paths r matches: Path, and for an optional
// catch-all also Path without its last segment.
func (r *RouteEntry) patterns() ([]string, error) {
	if !r.OptionalSplat {
		return []string{r.Path}, nil
	}
	i := strings.LastIndex(r.Path, "/")
	last := r.Path[i+1:]
	if !strings.HasPrefix(last, "{") || !strings.HasSuffix(last, "...}") {
		return nil, fmt.Errorf("optionalSplat route path %q must end in a {name...} segment", r.Path)
	}
	base := r.Path[:i]
	if base == "" {
		base = "/"
	}
	return []string{r.Path, base}, nil
}

// registerPattern lets net/http parse the pattern for path, which catches
// bad wildcards and conflicts with earlier routes.
func registerPattern(mux *http.ServeMux, path string, h http.Handler) (err error) {
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("path %q: %v", path, r)
		}
	}()
	mux.Handle(http.MethodGet+" "+muxPattern(path), h)
	return nil
}

// LayoutDataKey returns the routes.json data key of the layout Layouts[level]
// for its own key name: LayoutDataKey(0, "orgs") is "$layout[0].orgs". The
// /_data stream sends the layout's data frames under the same key.
func LayoutDataKey(level int, name string) string {
	return "$layout[" + strconv.Itoa(level) + "]." + name
}

// notFoundPrefix starts the key a render or a /_data stream gives data of
// the not-found page, which shows inside another route when one of that
// route's required keys finds nothing. It never appears in routes.json.
const notFoundPrefix = "$not-found."

// parseDataKey splits a routes.json data key. A page key gives level -1. A
// "$layout[i].name" key gives i and name. Any other key starting with "$"
// is an error.
func parseDataKey(key string) (level int, name string, err error) {
	if !strings.HasPrefix(key, "$") {
		return -1, key, nil
	}
	rest, ok := strings.CutPrefix(key, "$layout[")
	digits, name, found := strings.Cut(rest, "].")
	n, convErr := strconv.Atoi(digits)
	if !ok || !found || convErr != nil || n < 0 || strconv.Itoa(n) != digits || name == "" {
		return 0, "", errors.New(`keys starting with "$" are reserved; a layout's keys look like "$layout[0].name"`)
	}
	return n, name, nil
}

// checkRefs makes sure every {"$param": name} in an input template names a
// param of the route and every {"$search": name} names a query param.
func checkRefs(input json.RawMessage, params []string) error {
	if len(input) == 0 {
		return nil
	}
	var v any
	if err := json.Unmarshal(input, &v); err != nil {
		return fmt.Errorf("input: %w", err)
	}
	var walk func(any) error
	walk = func(v any) error {
		switch t := v.(type) {
		case map[string]any:
			if name, ok := refName(t, "$param"); ok {
				if !slices.Contains(params, name) {
					return fmt.Errorf("input references unknown param %q", name)
				}
				return nil
			}
			if name, ok := refName(t, "$search"); ok {
				if name == "" {
					return errors.New("input references an empty search param")
				}
				return nil
			}
			for _, child := range t {
				if err := walk(child); err != nil {
					return err
				}
			}
		case []any:
			for _, child := range t {
				if err := walk(child); err != nil {
					return err
				}
			}
		}
		return nil
	}
	return walk(v)
}

// Error codes for JSON error bodies ({"error": code}).
const (
	CodeNoRoute        = "no_route"
	CodeBadPath        = "bad_path"
	CodeNotImplemented = "not_implemented"
)

// FrameType is the "type" field of a /_data NDJSON line.
type FrameType string

// Frame types.
const (
	FrameMatch    FrameType = "match"
	FrameContext  FrameType = "context"
	FrameData     FrameType = "data"
	FrameDone     FrameType = "done"
	FrameRedirect FrameType = "redirect"
	FrameStatus   FrameType = "status"
)

// ErrorCode is the code of a failed data frame. It is the only thing the
// client learns about a failure: the Go error behind it stays in the
// server's logs.
type ErrorCode string

// Error codes for failed data frames.
const (
	ErrCodeNotFound     ErrorCode = "not_found"
	ErrCodeLoaderFailed ErrorCode = "loader_failed"
	ErrCodeTimeout      ErrorCode = "timeout"
	ErrCodeForbidden    ErrorCode = "forbidden"
	ErrCodeBadPath      ErrorCode = "bad_path"
)

var errorCodes = []ErrorCode{ErrCodeNotFound, ErrCodeLoaderFailed, ErrCodeTimeout, ErrCodeForbidden, ErrCodeBadPath}

// ErrorCodes returns every valid ErrorCode.
func ErrorCodes() []ErrorCode { return slices.Clone(errorCodes) }

// Valid reports whether c is one of the codes in [ErrorCodes].
func (c ErrorCode) Valid() bool { return slices.Contains(errorCodes, c) }

// DataStreamFrame is one line of a /_data response:
//
//	{"type":"match","buildId":"dev","route":"machines-detail","params":{"id":"m1"}}
//	{"type":"context","context":{"auth":{"viewer":{"id":"u1","name":"Ada"}}}}
//	{"type":"data","key":"summary","ok":true,"data":{...}}
//	{"type":"data","key":"detail","ok":false,"error":{"code":"timeout"}}
//	{"type":"done"}
//
// The context frame carries the client values the route's middlewares
// returned, keyed by middleware name. The server sends it only when the chain let the request
// through and gave at least one value. Without it the context is empty.
//
// When middleware denies the request, the stream is a single control
// frame, with no match, context, data or done:
//
//	{"type":"redirect","location":"/auth/login?next=/machines/m1"}
//	{"type":"status","status":403}
//
// A loader that redirects ends the stream with a redirect frame in place
// of done.
type DataStreamFrame struct {
	Type FrameType `json:"type"`

	BuildID string            `json:"buildId,omitempty"`
	Route   string            `json:"route,omitempty"`
	Params  map[string]string `json:"params,omitempty"`

	// Context is a JSON object of middleware name to value.
	Context json.RawMessage `json:"context,omitempty"`

	Key   string          `json:"key,omitempty"`
	OK    *bool           `json:"ok,omitempty"`
	Data  json.RawMessage `json:"data,omitempty"`
	Error *DataError      `json:"error,omitempty"`

	Location string `json:"location,omitempty"`
	Status   int    `json:"status,omitempty"`
}

// DataError is the error of a failed data frame. Message is optional and
// must be a fixed, safe string, never a Go error's text.
type DataError struct {
	Code    ErrorCode `json:"code"`
	Message string    `json:"message,omitempty"`
}

// Validate checks that f has the fields its type needs and no others.
func (f *DataStreamFrame) Validate() error {
	hasMatch := f.BuildID != "" || f.Route != "" || f.Params != nil
	hasContext := f.Context != nil
	hasData := f.Key != "" || f.OK != nil || f.Data != nil || f.Error != nil
	hasRedirect := f.Location != ""
	hasStatus := f.Status != 0
	switch f.Type {
	case FrameMatch:
		if hasContext || hasData || hasRedirect || hasStatus {
			return errors.New("match frame has extra fields")
		}
		if f.BuildID == "" || f.Route == "" {
			return errors.New("match frame needs buildId and route")
		}
	case FrameContext:
		if hasMatch || hasData || hasRedirect || hasStatus {
			return errors.New("context frame has extra fields")
		}
		var obj map[string]json.RawMessage
		if !hasContext || json.Unmarshal(f.Context, &obj) != nil || obj == nil {
			return errors.New("context frame needs a context object")
		}
	case FrameData:
		if hasMatch || hasContext || hasRedirect || hasStatus {
			return errors.New("data frame has extra fields")
		}
		return f.validateData()
	case FrameDone:
		if hasMatch || hasContext || hasData || hasRedirect || hasStatus {
			return errors.New("done frame has extra fields")
		}
	case FrameRedirect:
		if hasMatch || hasContext || hasData || hasStatus {
			return errors.New("redirect frame has extra fields")
		}
		if !safeLocation(f.Location) {
			return fmt.Errorf("redirect frame: location %q is not a same-origin path", f.Location)
		}
	case FrameStatus:
		if hasMatch || hasContext || hasData || hasRedirect {
			return errors.New("status frame has extra fields")
		}
		if f.Status < 400 || f.Status > 599 {
			return fmt.Errorf("status frame: status %d, want 4xx or 5xx", f.Status)
		}
	default:
		return fmt.Errorf("unknown frame type %q", f.Type)
	}
	return nil
}

func (f *DataStreamFrame) validateData() error {
	if f.Key == "" || f.OK == nil {
		return errors.New("data frame needs key and ok")
	}
	if *f.OK {
		if f.Data == nil || f.Error != nil {
			return errors.New("ok data frame needs data and no error")
		}
		return nil
	}
	if f.Error == nil || f.Data != nil {
		return errors.New("failed data frame needs error and no data")
	}
	if !f.Error.Code.Valid() {
		return fmt.Errorf("failed data frame: unknown error code %q", f.Error.Code)
	}
	return nil
}

// safeLocation reports whether loc is a path on the same origin: it starts
// with a single "/", so "//evil.com" and "/\\evil.com" are out, and has no
// control characters.
func safeLocation(loc string) bool {
	if !strings.HasPrefix(loc, "/") || strings.HasPrefix(loc, "//") || strings.HasPrefix(loc, "/\\") {
		return false
	}
	return !strings.ContainsFunc(loc, unicode.IsControl)
}

// maxFrameBytes bounds one NDJSON line.
const maxFrameBytes = 8 << 20

// ParseDataStream reads a complete /_data NDJSON stream and checks its
// order: either a single redirect or status frame, when middleware denied
// the request, or one match frame, an optional context frame, data frames
// with distinct keys and done, or redirect when a loader redirected. A stream that ends any other way was cut
// off and is an error.
func ParseDataStream(r io.Reader) ([]DataStreamFrame, error) {
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 0, 64<<10), maxFrameBytes)
	var frames []DataStreamFrame
	for line := 1; sc.Scan(); line++ {
		b := sc.Bytes()
		if len(bytes.TrimSpace(b)) == 0 {
			return nil, fmt.Errorf("data stream line %d: empty line", line)
		}
		var f DataStreamFrame
		if err := decodeStrict(b, &f); err != nil {
			return nil, fmt.Errorf("data stream line %d: %w", line, err)
		}
		if err := f.Validate(); err != nil {
			return nil, fmt.Errorf("data stream line %d: %w", line, err)
		}
		frames = append(frames, f)
	}
	if err := sc.Err(); err != nil {
		return nil, fmt.Errorf("data stream: %w", err)
	}
	if err := checkFrameOrder(frames); err != nil {
		return nil, fmt.Errorf("data stream: %w", err)
	}
	return frames, nil
}

func checkFrameOrder(frames []DataStreamFrame) error {
	if len(frames) == 1 && isControlFrame(frames[0].Type) {
		return nil
	}
	if len(frames) < 2 {
		return errors.New("want a redirect or status frame, or a match frame and a closing frame")
	}
	if frames[0].Type != FrameMatch {
		return fmt.Errorf("first frame is %q, want match", frames[0].Type)
	}
	last := len(frames) - 1
	switch frames[last].Type {
	case FrameDone, FrameRedirect:
	case FrameStatus:
		return fmt.Errorf("%s frame must be the only frame", frames[last].Type)
	default:
		return errors.New("stream does not end with a done, redirect or status frame")
	}
	first := 1
	if frames[1].Type == FrameContext {
		first = 2
	}
	seen := map[string]bool{}
	for i := first; i < last; i++ {
		f := &frames[i]
		if f.Type != FrameData {
			return fmt.Errorf("frame %d is %q, want data", i+1, f.Type)
		}
		if seen[f.Key] {
			return fmt.Errorf("frame %d: key %q repeated", i+1, f.Key)
		}
		seen[f.Key] = true
	}
	return nil
}

// isControlFrame reports whether t ends a stream that middleware denied.
func isControlFrame(t FrameType) bool { return t == FrameRedirect || t == FrameStatus }

// CheckStream checks a parsed stream against the manifest: unless
// middleware denied the request, the matched route exists, its params are
// filled, and there is exactly one data frame per key the route declares,
// or at most one when a loader's redirect ended the stream. The not-found
// page's keys may follow a required key that failed with not_found.
func (m *RouteManifest) CheckStream(frames []DataStreamFrame) error {
	if err := checkFrameOrder(frames); err != nil {
		return err
	}
	if len(frames) == 1 {
		return nil
	}
	match := frames[0]
	r, ok := m.Route(match.Route)
	if !ok {
		return fmt.Errorf("match frame: unknown route %q", match.Route)
	}
	for i, p := range r.Params {
		// A catch-all ({name...}), always the last param, can be "" on "/docs/"
		// and, when optionalSplat is true, on "/docs".
		v, ok := match.Params[p]
		splat := i == len(r.Params)-1 && strings.HasSuffix(r.Path, "...}")
		if !ok || (v == "" && !splat) {
			return fmt.Errorf("match frame: param %q missing", p)
		}
	}
	for p := range match.Params {
		if !slices.Contains(r.Params, p) {
			return fmt.Errorf("match frame: route %q has no param %q", r.ID, p)
		}
	}
	notFound, _ := m.Route(NotFoundRouteID)
	got := map[string]bool{}
	missing := false
	for i := 1; i < len(frames)-1; i++ {
		if frames[i].Type == FrameContext {
			continue
		}
		key := frames[i].Key
		if name, ok := strings.CutPrefix(key, notFoundPrefix); ok && missing && notFound != nil {
			if _, ok := notFound.Data[name]; ok {
				continue
			}
		}
		d, ok := r.Data[key]
		if !ok {
			return fmt.Errorf("data frame: route %q has no data key %q", r.ID, key)
		}
		if e := frames[i].Error; e != nil && e.Code == ErrCodeNotFound && !d.Optional {
			missing = true
		}
		got[key] = true
	}
	if frames[len(frames)-1].Type == FrameRedirect {
		return nil
	}
	for key := range r.Data {
		if !got[key] {
			return fmt.Errorf("no data frame for key %q", key)
		}
	}
	return nil
}
