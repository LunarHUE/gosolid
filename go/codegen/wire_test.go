package codegen_test

import (
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"testing"

	"github.com/lunarhue/gosolid/go/codegen"
	"github.com/lunarhue/gosolid/go/codegen/testdata/analyze/wire"
	"github.com/lunarhue/gosolid/go/gosolid"
)

// wireSchemas returns the wire fixture's schema from both generators.
func wireSchemas(t *testing.T) map[string]codegen.Schema {
	t.Helper()
	reflected, err := codegen.SchemaOf(wireApp(t))
	if err != nil {
		t.Fatal(err)
	}
	analyzed, err := analyze(t, "wire")
	if err != nil {
		t.Fatal(err)
	}
	return map[string]codegen.Schema{"reflect": reflected, "analyze": analyzed}
}

func wireApp(t *testing.T) *gosolid.App {
	t.Helper()
	app, err := gosolid.New()
	if err != nil {
		t.Fatal(err)
	}
	wire.Register(app)
	return app
}

func capability(t *testing.T, s codegen.Schema, name string) codegen.CapabilitySchema {
	t.Helper()
	i := slices.IndexFunc(s.Capabilities, func(c codegen.CapabilitySchema) bool { return c.Name == name })
	if i < 0 {
		t.Fatalf("no capability %q", name)
	}
	return s.Capabilities[i]
}

// conforms reports how the JSON value v differs from what typ allows. An
// unknown type is an error too, so a test can't pass by typing nothing.
func conforms(typ *codegen.Type, v any) error {
	bad := fmt.Errorf("%T value %v does not fit type kind %d", v, v, typ.Kind)
	var ok bool
	switch typ.Kind {
	case codegen.TypeBoolean:
		_, ok = v.(bool)
	case codegen.TypeNumber:
		_, ok = v.(float64)
	case codegen.TypeString:
		_, ok = v.(string)
	case codegen.TypePointer:
		if v == nil {
			return nil
		}
		return conforms(typ.Elem, v)
	case codegen.TypeSlice, codegen.TypeArray:
		if v == nil && typ.Kind == codegen.TypeSlice {
			return nil
		}
		var list []any
		list, ok = v.([]any)
		for i, e := range list {
			if err := conforms(typ.Elem, e); err != nil {
				return fmt.Errorf("[%d]: %w", i, err)
			}
		}
	case codegen.TypeMap:
		if v == nil {
			return nil
		}
		var m map[string]any
		m, ok = v.(map[string]any)
		for k, e := range m {
			if err := conforms(typ.Elem, e); err != nil {
				return fmt.Errorf("%s: %w", k, err)
			}
		}
	case codegen.TypeObject:
		var m map[string]any
		if m, ok = v.(map[string]any); !ok {
			return bad
		}
		known := map[string]bool{}
		for _, f := range typ.Fields {
			known[f.Name] = true
			e, set := m[f.Name]
			if !set {
				if f.Optional {
					continue
				}
				return fmt.Errorf("%s: missing", f.Name)
			}
			ft := f.Type
			if f.Quoted {
				ft = &codegen.Type{Kind: codegen.TypeString}
			}
			if err := conforms(ft, e); err != nil {
				return fmt.Errorf("%s: %w", f.Name, err)
			}
		}
		for k := range m {
			if !known[k] {
				return fmt.Errorf("%s: not in the type", k)
			}
		}
	default:
		return errors.New("type is unknown or a reference")
	}
	if !ok {
		return bad
	}
	return nil
}

func parseJSON(t *testing.T, s string) any {
	t.Helper()
	var v any
	if err := json.Unmarshal([]byte(s), &v); err != nil {
		t.Fatal(err)
	}
	return v
}

// What encoding/json sends for a loader's output must fit the type both
// generators give it.
func TestWireOutput(t *testing.T) {
	n := uintptr(3)
	tests := []struct {
		cap  string
		val  any
		want string
	}{
		{"uintptr", uintptr(7), `7`},
		{"uintptrs", wire.Uintptrs{}, `{"value":0,"ptr":null,"list":null,"named":0,"keys":null,"quoted":"0"}`},
		{
			"uintptrs",
			wire.Uintptrs{Value: 1, Ptr: &n, List: []uintptr{1}, Named: 2, Keys: map[uintptr]string{7: "x"}, Quoted: 7},
			`{"value":1,"ptr":3,"list":[1],"named":2,"keys":{"7":"x"},"quoted":"7"}`,
		},
	}
	schemas := wireSchemas(t)
	for _, tt := range tests {
		got, err := json.Marshal(tt.val)
		if err != nil {
			t.Fatal(err)
		}
		if string(got) != tt.want {
			t.Errorf("%s: JSON = %s, want %s", tt.cap, got, tt.want)
		}
		for name, s := range schemas {
			if err := conforms(capability(t, s, tt.cap).Output, parseJSON(t, string(got))); err != nil {
				t.Errorf("%s %s: %s: %v", name, tt.cap, got, err)
			}
		}
	}
}
