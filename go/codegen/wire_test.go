package codegen_test

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/netip"
	"slices"
	"testing"
	"time"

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
func conforms(typ *codegen.Type, v any) error { return conformsIn(typ, v, false) }

// conformsIn is conforms, but accepts unknown types if anyOK is set.
func conformsIn(typ *codegen.Type, v any, anyOK bool) error {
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
		return conformsIn(typ.Elem, v, anyOK)
	case codegen.TypeSlice, codegen.TypeArray:
		if v == nil && typ.Kind == codegen.TypeSlice {
			return nil
		}
		var list []any
		list, ok = v.([]any)
		for i, e := range list {
			if err := conformsIn(typ.Elem, e, anyOK); err != nil {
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
			if err := conformsIn(typ.Elem, e, anyOK); err != nil {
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
				if f.Type.Kind == codegen.TypePointer {
					ft = &codegen.Type{Kind: codegen.TypePointer, Elem: ft}
				}
			}
			if err := conformsIn(ft, e, anyOK); err != nil {
				return fmt.Errorf("%s: %w", f.Name, err)
			}
		}
		for k := range m {
			if !known[k] {
				return fmt.Errorf("%s: not in the type", k)
			}
		}
	case codegen.TypeUnknown, codegen.TypeRef:
		if anyOK {
			return nil
		}
		fallthrough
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
	at := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	atPtr := &at
	addr := netip.MustParseAddr("10.0.0.1")
	role := wire.Role(1)
	price := wire.Price{Price: wire.Money{Cents: 5}, Pair: [1]wire.Money{{Cents: 6}}}
	data := []byte("hi")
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
		{"time", (*time.Time)(nil), `null`},
		{"time", &at, `"2026-01-02T03:04:05Z"`},
		{"pointers", wire.Pointers{}, `{"time":null,"times":null,"zones":null,"deep":null,"addr":null,"role":null}`},
		{
			"pointers",
			wire.Pointers{
				Time: &at, Omit: &at, Times: []*time.Time{&at, nil}, Zones: map[string]*time.Time{"a": &at, "b": nil},
				Deep: &atPtr, Addr: &addr, Role: &role,
			},
			`{"time":"2026-01-02T03:04:05Z","omit":"2026-01-02T03:04:05Z","times":["2026-01-02T03:04:05Z",null],` +
				`"zones":{"a":"2026-01-02T03:04:05Z","b":null},"deep":"2026-01-02T03:04:05Z","addr":"10.0.0.1","role":"admin"}`,
		},
		{
			"bytes",
			wire.Bytes{},
			`{"data":null,"blob":null,"plain":null,"chunks":null,"ptr":null,"hash":[0,0],"roles":null,"ptrRoles":null,"pair":["viewer","viewer"]}`,
		},
		{
			"bytes",
			wire.Bytes{
				Data: data, Blob: data, Plain: []wire.Plain{1}, Chunks: [][]byte{data, nil}, Ptr: &data,
				Roles: []wire.Role{1, 0}, PtrRoles: []wire.PtrRole{1},
			},
			`{"data":"aGk=","blob":"aGk=","plain":"AQ==","chunks":["aGk=",null],"ptr":"aGk=","hash":[0,0],` +
				`"roles":["admin","viewer"],"ptrRoles":["admin"],"pair":["viewer","viewer"]}`,
		},
		{"money", wire.Money{Cents: 5}, `{"Cents":5}`},
		{"price", price, `{"price":{"Cents":5},"pair":[{"Cents":6}]}`},
		{"pricePtr", &price, `{"price":"5","pair":["6"]}`},
		{"prices", []wire.Price{price}, `[{"price":"5","pair":["6"]}]`},
		{"priceMap", map[string]wire.Price{"a": price}, `{"a":{"price":{"Cents":5},"pair":[{"Cents":6}]}}`},
		{
			"embeds", wire.Embeds{Price: price, Tax: &wire.Tax{Tax: wire.Money{Cents: 1}}},
			`{"price":{"Cents":5},"pair":[{"Cents":6}],"tax":"1"}`,
		},
		{"text", wire.Text{}, `{"any":null}`},
		{"text", wire.Text{Any: role}, `{"any":"admin"}`},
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

// A custom MarshalJSON can write anything, so its type stays unknown, but a
// slice of such bytes is still an array.
func TestWireCustomJSON(t *testing.T) {
	flag := wire.Flag(1)
	got, err := json.Marshal(wire.Flags{Flags: []wire.Flag{1, 0}, Ptr: &flag})
	if err != nil {
		t.Fatal(err)
	}
	if want := `{"flags":[true,false],"ptr":true}`; string(got) != want {
		t.Errorf("JSON = %s, want %s", got, want)
	}
	for name, s := range wireSchemas(t) {
		out := capability(t, s, "flags").Output
		if f := field(t, out, "flags"); f.Type.Kind != codegen.TypeSlice || f.Type.Elem.Kind != codegen.TypeUnknown {
			t.Errorf("%s: flags = %+v", name, f.Type)
		}
		if f := field(t, out, "ptr"); f.Type.Kind != codegen.TypeUnknown {
			t.Errorf("%s: ptr = %+v", name, f.Type)
		}
	}
}
