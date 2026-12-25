package codegen_test

import (
	"bytes"
	"encoding/json"
	"fmt"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/lunarhue/gosolid/go/codegen"
	"github.com/lunarhue/gosolid/go/codegen/testdata/analyze/promoted"
	"github.com/lunarhue/gosolid/go/codegen/testdata/analyze/quoted"
	"github.com/lunarhue/gosolid/go/codegen/testdata/analyze/tagembed"
	"github.com/lunarhue/gosolid/go/codegen/testdata/analyze/tagnames"
	"github.com/lunarhue/gosolid/go/gosolid"
)

// Both generators must write the same golden file for each fixture, and
// the types must describe what encoding/json does with its samples.
func TestFieldFixtures(t *testing.T) {
	tests := []struct {
		pkg      string
		register func(*gosolid.App)
		samples  map[string][]any
	}{
		{"promoted", promoted.Register, promoted.Samples},
		{"quoted", quoted.Register, quoted.Samples},
		{"tagembed", tagembed.Register, tagembed.Samples},
		{"tagnames", tagnames.Register, tagnames.Samples},
	}
	for _, tt := range tests {
		check := func(t *testing.T, s codegen.Schema) {
			t.Helper()
			checkGolden(t, filepath.Join("testdata", tt.pkg+".gen.ts"), codegen.EmitSchema(s))
			for _, c := range s.Capabilities {
				if len(tt.samples[c.Name]) == 0 {
					t.Errorf("%s has no samples", c.Name)
				}
				checkSamples(t, c.Name, c.Output, tt.samples[c.Name])
			}
		}
		t.Run(tt.pkg+"/reflect", func(t *testing.T) {
			app, err := gosolid.New()
			if err != nil {
				t.Fatal(err)
			}
			tt.register(app)
			s, err := codegen.SchemaOf(app)
			if err != nil {
				t.Fatal(err)
			}
			check(t, s)
		})
		t.Run(tt.pkg+"/analyze", func(t *testing.T) {
			t.Parallel()
			s, err := analyze(t, tt.pkg)
			if err != nil {
				t.Fatal(err)
			}
			for _, c := range s.Capabilities {
				dropDocs(c.Input)
				dropDocs(c.Output)
			}
			check(t, s)
		})
	}
}

// encoding/json fills a tagged unexported embed on input too.
func TestTaggedEmbedInput(t *testing.T) {
	var v tagembed.Value
	dec := json.NewDecoder(strings.NewReader(`{"id":"1","meta":{"A":"sent"}}`))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&v); err != nil {
		t.Fatal(err)
	}
	if got, err := json.Marshal(v); err != nil || string(got) != `{"id":"1","meta":{"A":"sent"}}` {
		t.Errorf("got %s, %v", got, err)
	}
}

// checkSamples marshals each sample and compares the JSON with typ. Every
// top-level field of typ must show up in at least one sample.
func checkSamples(t *testing.T, name string, typ *codegen.Type, samples []any) {
	t.Helper()
	sent := map[string]bool{}
	for _, v := range samples {
		data, err := json.Marshal(v)
		if err != nil {
			t.Fatal(err)
		}
		dec := json.NewDecoder(bytes.NewReader(data))
		var got any
		if err := dec.Decode(&got); err != nil {
			t.Fatal(err)
		}
		if err := conforms(typ, got); err != nil {
			t.Errorf("%s: %s does not fit the generated type: %v", name, data, err)
		}
		if obj, ok := got.(map[string]any); ok {
			for k := range obj {
				sent[k] = true
			}
		}
	}
	for _, f := range typ.Fields {
		if !sent[f.Name] {
			t.Errorf("%s: no sample encodes field %s", name, f.Name)
		}
	}
}

// conforms reports how the JSON value v differs from t.
func conforms(t *codegen.Type, v any) error {
	want := reflect.Invalid
	switch t.Kind {
	case codegen.TypeUnknown, codegen.TypeRef:
		return nil
	case codegen.TypeBoolean:
		want = reflect.Bool
	case codegen.TypeNumber:
		want = reflect.Float64
	case codegen.TypeString:
		want = reflect.String
	case codegen.TypePointer:
		if v == nil {
			return nil
		}
		return conforms(t.Elem, v)
	case codegen.TypeSlice, codegen.TypeArray:
		list, ok := v.([]any)
		if !ok && (v != nil || t.Kind == codegen.TypeArray) {
			return fmt.Errorf("%v is not an array", v)
		}
		for _, e := range list {
			if err := conforms(t.Elem, e); err != nil {
				return err
			}
		}
		return nil
	case codegen.TypeMap:
		obj, ok := v.(map[string]any)
		if !ok && v != nil {
			return fmt.Errorf("%v is not a map", v)
		}
		for _, e := range obj {
			if err := conforms(t.Elem, e); err != nil {
				return err
			}
		}
		return nil
	case codegen.TypeObject:
		obj, ok := v.(map[string]any)
		if !ok {
			return fmt.Errorf("%v is not an object", v)
		}
		for k := range obj {
			if !slices.ContainsFunc(t.Fields, func(f codegen.Field) bool { return f.Name == k }) {
				return fmt.Errorf("the type has no field %q", k)
			}
		}
		for _, f := range t.Fields {
			fv, ok := obj[f.Name]
			if !ok {
				if !f.Optional {
					return fmt.Errorf("required field %q is missing", f.Name)
				}
				continue
			}
			ft := f.Type
			if f.Quoted {
				ft = &codegen.Type{Kind: codegen.TypeString}
				if f.Type.Kind == codegen.TypePointer {
					ft = &codegen.Type{Kind: codegen.TypePointer, Elem: ft}
				}
			}
			if err := conforms(ft, fv); err != nil {
				return fmt.Errorf("field %q: %w", f.Name, err)
			}
		}
		return nil
	}
	if got := reflect.ValueOf(v).Kind(); got != want {
		return fmt.Errorf("%v is a %s, not a %s", v, got, want)
	}
	return nil
}
