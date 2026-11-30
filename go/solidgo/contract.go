package solidgo

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strings"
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
	// Module is the page file relative to the app root.
	Module string `json:"module"`
	// Layouts lists the layout files wrapping the page, outermost first.
	Layouts []string `json:"layouts"`
	// Meta maps a middleware name to the rule the route gives it.
	Meta map[string]json.RawMessage `json:"meta"`
	// Data maps a key to the capability that loads it.
	Data map[string]DataDescriptor `json:"data"`
}

// DataDescriptor is one entry of a route's data export. In Input, an object
// {"$param": "id"} stands for the matched id param; any other JSON value
// passes through unchanged.
type DataDescriptor struct {
	Capability string          `json:"capability"`
	Input      json.RawMessage `json:"input,omitempty"`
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
	return &m, nil
}

// Validate reports the first problem in m. Two routes whose paths net/http
// would consider conflicting are an error.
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
		if err := registerPattern(mux, r.Path); err != nil {
			return fmt.Errorf("route %q: %w", r.ID, err)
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
			if !validName(d.Capability) {
				return fmt.Errorf("route %q: data %q: invalid capability name %q", r.ID, key, d.Capability)
			}
			if err := checkParamRefs(d.Input, params); err != nil {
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

// registerPattern lets net/http parse the pattern, which catches bad
// wildcards and conflicts with earlier routes.
func registerPattern(mux *http.ServeMux, path string) (err error) {
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("path %q: %v", path, r)
		}
	}()
	mux.Handle(http.MethodGet+" "+path, http.NotFoundHandler())
	return nil
}

// checkParamRefs makes sure every {"$param": name} in an input template
// names a param of the route.
func checkParamRefs(input json.RawMessage, params []string) error {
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
			if ref, ok := t["$param"]; ok && len(t) == 1 {
				name, _ := ref.(string)
				if !slices.Contains(params, name) {
					return fmt.Errorf("input references unknown param %q", name)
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
	FrameMatch FrameType = "match"
	FrameData  FrameType = "data"
	FrameDone  FrameType = "done"
)

// DataStreamFrame is one line of a /_data response:
//
//	{"type":"match","buildId":"dev","route":"machines-detail","params":{"id":"m1"}}
//	{"type":"data","key":"summary","ok":true,"data":{...}}
//	{"type":"data","key":"detail","ok":false,"error":{"message":"..."}}
//	{"type":"done"}
type DataStreamFrame struct {
	Type FrameType `json:"type"`

	BuildID string            `json:"buildId,omitempty"`
	Route   string            `json:"route,omitempty"`
	Params  map[string]string `json:"params,omitempty"`

	Key   string          `json:"key,omitempty"`
	OK    *bool           `json:"ok,omitempty"`
	Data  json.RawMessage `json:"data,omitempty"`
	Error *DataError      `json:"error,omitempty"`
}

// DataError is the error of a failed data frame.
type DataError struct {
	Message string `json:"message"`
}

// Validate checks that f has the fields its type needs and no others.
func (f *DataStreamFrame) Validate() error {
	hasMatch := f.BuildID != "" || f.Route != "" || f.Params != nil
	hasData := f.Key != "" || f.OK != nil || f.Data != nil || f.Error != nil
	switch f.Type {
	case FrameMatch:
		if hasData {
			return errors.New("match frame has data fields")
		}
		if f.BuildID == "" || f.Route == "" {
			return errors.New("match frame needs buildId and route")
		}
	case FrameData:
		if hasMatch {
			return errors.New("data frame has match fields")
		}
		if f.Key == "" || f.OK == nil {
			return errors.New("data frame needs key and ok")
		}
		if *f.OK && (f.Data == nil || f.Error != nil) {
			return errors.New("ok data frame needs data and no error")
		}
		if !*f.OK && (f.Error == nil || f.Error.Message == "" || f.Data != nil) {
			return errors.New("failed data frame needs error.message and no data")
		}
	case FrameDone:
		if hasMatch || hasData {
			return errors.New("done frame has extra fields")
		}
	default:
		return fmt.Errorf("unknown frame type %q", f.Type)
	}
	return nil
}

// maxFrameBytes bounds one NDJSON line.
const maxFrameBytes = 8 << 20

// ParseDataStream reads a complete /_data NDJSON stream and checks its
// order: one match frame, data frames with distinct keys, then done. A
// stream without the done frame was cut off and is an error.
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
	if len(frames) < 2 {
		return errors.New("want at least a match and a done frame")
	}
	if frames[0].Type != FrameMatch {
		return fmt.Errorf("first frame is %q, want match", frames[0].Type)
	}
	last := len(frames) - 1
	if frames[last].Type != FrameDone {
		return errors.New("stream does not end with a done frame")
	}
	seen := map[string]bool{}
	for i := 1; i < last; i++ {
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

// CheckStream checks a parsed stream against the manifest: the matched
// route exists, its params are filled, and there is exactly one data frame
// per key the route declares.
func (m *RouteManifest) CheckStream(frames []DataStreamFrame) error {
	if err := checkFrameOrder(frames); err != nil {
		return err
	}
	match := frames[0]
	r, ok := m.Route(match.Route)
	if !ok {
		return fmt.Errorf("match frame: unknown route %q", match.Route)
	}
	for _, p := range r.Params {
		if match.Params[p] == "" {
			return fmt.Errorf("match frame: param %q missing", p)
		}
	}
	for p := range match.Params {
		if !slices.Contains(r.Params, p) {
			return fmt.Errorf("match frame: route %q has no param %q", r.ID, p)
		}
	}
	got := map[string]bool{}
	for _, f := range frames[1 : len(frames)-1] {
		if _, ok := r.Data[f.Key]; !ok {
			return fmt.Errorf("data frame: route %q has no data key %q", r.ID, f.Key)
		}
		got[f.Key] = true
	}
	for key := range r.Data {
		if !got[key] {
			return fmt.Errorf("no data frame for key %q", key)
		}
	}
	return nil
}
