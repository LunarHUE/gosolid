package gosolid

import (
	"bytes"
	"encoding/json"
	"fmt"
	"maps"
	"slices"
)

// parseMatcher compiles b, the bytes of a routes.json, for the App. Unlike
// [ParseRouteManifest] followed by [NewMatcher], it keeps the order b lists
// each route's meta keys in. That order is the file's only record of which
// layout a key came from, and it is lost once Meta is a map.
func parseMatcher(b []byte) (*Matcher, error) {
	m, err := ParseRouteManifest(b)
	if err != nil {
		return nil, err
	}
	keys, err := readMetaKeys(b)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", RoutesFile, err)
	}
	return NewMatcher(*m, withMetaKeys(keys))
}

// withMetaKeys gives the meta keys of each route, by its index in the
// manifest, in the order routes.json lists them.
func withMetaKeys(keys [][]string) MatcherOption {
	return func(c *matcherConfig) { c.metaKeys = keys }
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

// readMetaKeys returns the meta keys of each route in b, in file order.
func readMetaKeys(b []byte) ([][]string, error) {
	var m struct {
		Routes []struct {
			Meta objectKeys `json:"meta"`
		} `json:"routes"`
	}
	if err := json.Unmarshal(b, &m); err != nil {
		return nil, err
	}
	keys := make([][]string, len(m.Routes))
	for i := range m.Routes {
		keys[i] = m.Routes[i].Meta
	}
	return keys, nil
}

// metaOrder returns the keys of entry.Meta in the order their middlewares
// run. fileKeys is their order in routes.json, or nil when it isn't known.
// Without it, or on a route without layouts, which has one level, the keys
// run alphabetically. Keys fileKeys doesn't name go last.
func metaOrder(entry *RouteEntry, fileKeys []string) []string {
	names := slices.Sorted(maps.Keys(entry.Meta))
	if len(entry.Layouts) == 0 || len(fileKeys) == 0 {
		return names
	}
	out := make([]string, 0, len(names))
	for _, name := range fileKeys {
		if _, ok := entry.Meta[name]; ok {
			out = append(out, name)
		}
	}
	for _, name := range names {
		if !slices.Contains(fileKeys, name) {
			out = append(out, name)
		}
	}
	return out
}
