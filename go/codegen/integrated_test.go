package codegen_test

import (
	"context"
	"encoding/json"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/lunarhue/gosolid/go/codegen"
	"github.com/lunarhue/gosolid/go/codegen/testdata/analyze/integrated"
	"github.com/lunarhue/gosolid/go/gosolid"
)

func integratedApp(t *testing.T) *gosolid.App {
	t.Helper()
	app, err := gosolid.New()
	if err != nil {
		t.Fatal(err)
	}
	integrated.Register(app)
	return app
}

// integratedSchemas returns the fixture's schema from both generators.
func integratedSchemas(t *testing.T) map[string]codegen.Schema {
	t.Helper()
	reflected, err := codegen.SchemaOf(integratedApp(t))
	if err != nil {
		t.Fatal(err)
	}
	analyzed, err := analyze(t, "integrated")
	if err != nil {
		t.Fatal(err)
	}
	return map[string]codegen.Schema{"reflect": reflected, "analyze": analyzed}
}

func TestIntegratedOutput(t *testing.T) {
	parent := integrated.Parent{Color: 1, Child: &integrated.Child{Parent: &integrated.Parent{Color: 2}}}
	handle, number, count := uintptr(7), json.Number("1.5"), integrated.Count(2)
	tests := []struct {
		cap  string
		val  any
		want string
	}{
		{"parent", parent, `{"color":1,"child":{"parent":{"color":2,"child":null}}}`},
		{"child", parent.Child, `{"parent":{"color":2,"child":null}}`},
		{"quoted", integrated.Quoted{}, `{"handle":null,"number":null,"count":"0","ptr":null}`},
		{"quoted", integrated.Quoted{Handle: &handle, Number: &number, Count: 1, Ptr: &count}, `{"handle":"7","number":"1.5","count":"1","ptr":"2"}`},
		{"tagged", integrated.Tagged{}, `{"id":"","meta":null}`},
		{"tagged", integrated.NewTagged("1", "x"), `{"id":"1","meta":{"a":"x"}}`},
		{"promoted", integrated.Promoted{}, `{"id":""}`},
		{"promoted", integrated.NewPromoted("1", "x"), `{"id":"1","a":"x"}`},
		{
			"nested", integrated.Nested{List: []integrated.Tagged{{}}, ByKey: map[string]integrated.Promoted{"k": integrated.NewPromoted("1", "x")}},
			`{"list":[{"id":"","meta":null}],"byKey":{"k":{"id":"1","a":"x"}}}`,
		},
	}
	schemas := integratedSchemas(t)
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

// Go and both generators must agree on which inputs are valid.
func TestIntegratedInput(t *testing.T) {
	tests := []struct {
		cap, input string
		ok         bool
	}{
		{"parent", `{"color":"red","child":{"parent":{"color":"red","child":null}}}`, true},
		{"parent", `{"color":"red","child":{"parent":{"color":1,"child":null}}}`, false},
		{"child", `{"parent":{"color":"red","child":{"parent":null}}}`, true},
		{"child", `{"parent":{"color":1,"child":null}}`, false},
		{"mode", `{"mode":"on"}`, true},
		{"mode", `{"mode":"never"}`, false},
		{"mode", `{"mode":1}`, false},
		{"quoted", `{"handle":null,"number":null,"count":"1","ptr":null}`, true},
		{"quoted", `{"handle":"7","number":"1.5","count":"1","ptr":"2"}`, true},
		{"quoted", `{"handle":7,"number":null,"count":"1","ptr":null}`, false},
		{"quoted", `{"handle":null,"number":1.5,"count":"1","ptr":null}`, false},
		{"quoted", `{"handle":null,"number":null,"count":1,"ptr":null}`, false},
		{"quoted", `{"handle":null,"number":null,"count":"1","ptr":2}`, false},
		{"tagged", `{"id":"1"}`, true},
		{"tagged", `{"id":"1","meta":null}`, false},
		{"tagged", `{"id":"1","meta":{"a":"x"}}`, false},
		{"promoted", `{"id":"1"}`, true},
		{"promoted", `{"id":"1","a":"x"}`, false},
		{"nested", `{"list":[{"id":"1"}],"byKey":{"k":{"id":"1"}}}`, true},
		{"nested", `{"list":[{"id":"1","meta":null}],"byKey":null}`, false},
		{"nested", `{"list":null,"byKey":{"k":{"id":"1","a":"x"}}}`, false},
		{"settable", `{"meta":{"a":"x"}}`, true},
		{"points", `{"point":{"p":{"x":1}}}`, true},
		{"points", `{"point":{"p":"1"}}`, false},
	}
	app := integratedApp(t)
	schemas := integratedSchemas(t)
	for _, tt := range tests {
		err := call(app, tt.cap, tt.input)
		if (err == nil) != tt.ok {
			t.Errorf("%s: Go decodes %s with error %v, want ok = %t", tt.cap, tt.input, err, tt.ok)
		}
		for name, s := range schemas {
			err := conforms(capability(t, s, tt.cap).Input, parseJSON(t, tt.input))
			if (err == nil) != tt.ok {
				t.Errorf("%s %s: %s: type check says %v, want ok = %t", name, tt.cap, tt.input, err, tt.ok)
			}
		}
	}
}

// call returns the error or panic from a call to a loader.
func call(app *gosolid.App, name, input string) (err error) {
	defer func() {
		if p := recover(); p != nil {
			err = fmt.Errorf("panic: %v", p)
		}
	}()
	_, err = app.Call(context.Background(), name, json.RawMessage(input))
	return err
}

// Rules follow the rules for inputs, and contexts those for outputs.
func TestIntegratedMiddleware(t *testing.T) {
	for name, s := range integratedSchemas(t) {
		i := slices.IndexFunc(s.Middlewares, func(m codegen.MiddlewareSchema) bool { return m.Name == "embed" })
		m := s.Middlewares[i]
		if f := field(t, m.Rule, "meta"); f.Type.Kind != codegen.TypeNever || !f.Optional {
			t.Errorf("%s: rule meta = %+v", name, f)
		}
		if f := field(t, m.Context, "meta"); f.Type.Kind != codegen.TypePointer || f.Optional {
			t.Errorf("%s: context meta = %+v", name, f)
		}
	}
}

type (
	ruleBase struct {
		Mode string `json:"mode" gosolid:"enum=on|off"`
	}
	RuleBase    ruleBase
	hiddenRule  struct{ *ruleBase }
	pointerRule struct{ *RuleBase }
	narrowedCtx struct {
		User *string `json:"user" gosolid:"nonnull=mode:on"`
	}
)

// A nonnull tag needs a rule field that clients can and must send.
func TestNonNullOnPromotedRule(t *testing.T) {
	tests := []struct {
		rule reflect.Type
		want string
	}{
		{reflect.TypeFor[ruleBase](), ""},
		{reflect.TypeFor[struct{ RuleBase }](), ""},
		{reflect.TypeFor[pointerRule](), "must not be omitempty or promoted through an embedded pointer"},
		{reflect.TypeFor[hiddenRule](), "export the struct or embed it by value"},
	}
	for _, tt := range tests {
		_, err := codegen.Generate(fakeRegistry{mws: []gosolid.MiddlewareInfo{{Name: "m", Rule: tt.rule, Client: reflect.TypeFor[narrowedCtx]()}}})
		if tt.want == "" && err != nil || tt.want != "" && (err == nil || !strings.Contains(err.Error(), tt.want)) {
			t.Errorf("%s: err = %v, want %q", tt.rule, err, tt.want)
		}
	}
}

// A type gets one interface per JSON shape, wherever a cycle is entered.
func TestIntegratedInterfaces(t *testing.T) {
	for name, s := range integratedSchemas(t) {
		out := string(codegen.EmitSchema(s))
		for typ, want := range map[string]int{"Parent": 2, "Child": 2, "Team": 1, "Member": 1} {
			got := strings.Count(out, "export interface "+typ+" ") + strings.Count(out, "export interface Integrated"+typ+" ")
			if got != want {
				t.Errorf("%s: %d interfaces for %s, want %d:\n%s", name, got, typ, want, out)
			}
		}
	}
}

// A schema must emit the same file after a trip through JSON.
func TestSchemaRoundTrip(t *testing.T) {
	schemas := integratedSchemas(t)
	for name, s := range wireSchemas(t) {
		schemas["wire "+name] = s
	}
	for name, s := range schemas {
		data, err := json.Marshal(s)
		if err != nil {
			t.Fatal(err)
		}
		var back codegen.Schema
		if err := json.Unmarshal(data, &back); err != nil {
			t.Fatal(err)
		}
		if got, want := string(codegen.EmitSchema(back)), string(codegen.EmitSchema(s)); got != want {
			t.Errorf("%s: got %s\nwant %s", name, got, want)
		}
	}
}

// level encodes as text only where encoding/json can take its address.
type level int

func (*level) MarshalText() ([]byte, error) { return []byte("low"), nil }

type leveled struct {
	Level level `json:"level" gosolid:"enum=low|high"`
}

func TestEnumOnUnaddressableText(t *testing.T) {
	gen := func(typ reflect.Type) (string, error) {
		out, err := codegen.Generate(fakeRegistry{caps: []gosolid.CapabilityInfo{{Name: "x", Kind: gosolid.KindLoader, Output: typ}}})
		return string(out), err
	}
	if data, err := json.Marshal(leveled{}); err != nil || string(data) != `{"level":0}` {
		t.Errorf("value: %s, %v", data, err)
	}
	const want = "field level: gosolid enum applies only to string fields; encoding/json can't take this value's address, so it skips a MarshalText method with a pointer receiver."
	if _, err := gen(reflect.TypeFor[leveled]()); err == nil || !strings.Contains(err.Error(), want) {
		t.Errorf("err = %v", err)
	}
	if _, err := analyze(t, "unaddressable"); err == nil || !strings.Contains(err.Error(), want) {
		t.Errorf("analyze: err = %v", err)
	}

	if data, err := json.Marshal(&leveled{}); err != nil || string(data) != `{"level":"low"}` {
		t.Errorf("pointer: %s, %v", data, err)
	}
	if out, err := gen(reflect.TypeFor[*leveled]()); err != nil || !strings.Contains(out, `level: "low" | "high";`) {
		t.Errorf("pointer: %s, %v", out, err)
	}
}

// textKey can be sent as a map key but not read as one.
type textKey struct{ N int }

func (textKey) MarshalText() ([]byte, error) { return []byte("k"), nil }

// readKey can be read as a map key but not sent as one.
type readKey struct{ N int }

func (*readKey) UnmarshalText([]byte) error { return nil }

func TestMapKeyDirections(t *testing.T) {
	for _, tt := range []struct {
		typ     reflect.Type
		in, out bool
	}{
		{typ: reflect.TypeFor[map[textKey]int](), out: true},
		{typ: reflect.TypeFor[map[readKey]int](), in: true},
		{typ: reflect.TypeFor[map[*readKey]int]()},
	} {
		gen := func(c gosolid.CapabilityInfo) error {
			c.Name, c.Kind = "x", gosolid.KindLoader
			_, err := codegen.Generate(fakeRegistry{caps: []gosolid.CapabilityInfo{c}})
			return err
		}
		goErr := json.Unmarshal([]byte(`{"k":1}`), reflect.New(tt.typ).Interface())
		if err := gen(gosolid.CapabilityInfo{Input: tt.typ}); (err == nil) != tt.in || (goErr == nil) != tt.in {
			t.Errorf("%s input: gen %v, Go %v, want ok = %t", tt.typ, err, goErr, tt.in)
		}
		_, goErr = json.Marshal(reflect.MakeMap(tt.typ).Interface())
		if err := gen(gosolid.CapabilityInfo{Output: tt.typ}); (err == nil) != tt.out || (goErr == nil) != tt.out {
			t.Errorf("%s output: gen %v, Go %v, want ok = %t", tt.typ, err, goErr, tt.out)
		}
	}
	if _, err := analyze(t, "inputkey"); err == nil || !strings.Contains(err.Error(), "inputkey.Key is not JSON-decodable") {
		t.Errorf("analyze: err = %v", err)
	}
}
