package codegen_test

import (
	"context"
	"encoding/json"
	"reflect"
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
	tests := []struct {
		cap  string
		val  any
		want string
	}{
		{"parent", parent, `{"color":1,"child":{"parent":{"color":2,"child":null}}}`},
		{"child", parent.Child, `{"parent":{"color":2,"child":null}}`},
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
	}
	app := integratedApp(t)
	schemas := integratedSchemas(t)
	for _, tt := range tests {
		_, err := app.Call(context.Background(), tt.cap, json.RawMessage(tt.input))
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
