package codegen_test

import (
	"reflect"
	"strings"
	"testing"

	"github.com/lunarhue/gosolid/go/codegen"
	"github.com/lunarhue/gosolid/go/gosolid"
)

func object(pkg, name string, fields ...codegen.Field) *codegen.Type {
	return &codegen.Type{Kind: codegen.TypeObject, PkgPath: pkg, Name: name, Fields: fields}
}

func str(name string) codegen.Field {
	return codegen.Field{Name: name, Type: &codegen.Type{Kind: codegen.TypeString}}
}

func TestEmitInterfaceNames(t *testing.T) {
	// Each output field holds a different Go type.
	out := object("", "",
		codegen.Field{Name: "a", Type: object("example.com/a", "Viewer", str("email"))},
		codegen.Field{Name: "b", Type: object("example.com/fleet-models", "Viewer", str("id"))},
		codegen.Field{Name: "c", Type: object("example.com/c", "Viewer", str("x"))},
		codegen.Field{Name: "c2", Type: object("example.com/x/c", "Viewer", str("y"))},
		codegen.Field{Name: "rec", Type: object("example.com/r", "Record", str("id"))},
		codegen.Field{Name: "mw", Type: object("example.com/r", "GosolidMiddleware", str("id"))},
		codegen.Field{Name: "p1", Type: object("example.com/p", "Page[example.com/a.Viewer]", str("one"))},
		codegen.Field{Name: "p2", Type: object("example.com/p", "Page[example.com/b.Viewer]", str("two"))},
		codegen.Field{Name: "private", Type: object("example.com/p", "private", str("inline"))},
		codegen.Field{Name: "empty", Type: object("example.com/p", "Empty")},
	)
	got := string(codegen.EmitSchema(codegen.Schema{Capabilities: []codegen.CapabilitySchema{
		{Name: "x", Kind: gosolid.KindLoader, Input: object("", ""), Output: out},
	}}))
	for _, want := range []string{
		"export interface Viewer {\n  email: string;\n}",
		"export interface CViewer {\n  x: string;\n}",
		"export interface FleetmodelsViewer {\n  id: string;\n}",
		"export interface Viewer2 {\n  y: string;\n}",
		"export interface RRecord {\n",
		"export interface RGosolidMiddleware {\n",
		"export interface AViewerPage {\n  one: string;\n}",
		"export interface BViewerPage {\n  two: string;\n}",
		"      private: {\n        inline: string;\n      };\n",
		"      empty: Record<string, never>;\n",
	} {
		if !strings.Contains(got, want) {
			t.Errorf("output lacks %q:\n%s", want, got)
		}
	}
}

func TestEmitDocs(t *testing.T) {
	typ := object("example.com/a", "Thing",
		codegen.Field{Name: "one", Doc: "One line.", Type: &codegen.Type{Kind: codegen.TypeNumber}},
		codegen.Field{Name: "many", Doc: "First.\n\nSecond, with */ inside.", Type: &codegen.Type{Kind: codegen.TypeNumber}},
	)
	typ.Doc = "Thing is a thing."
	got := string(codegen.EmitSchema(codegen.Schema{Capabilities: []codegen.CapabilitySchema{
		{Name: "x", Kind: gosolid.KindLoader, Input: typ, Output: typ},
	}}))
	want := "/** Thing is a thing. */\nexport interface Thing {\n" +
		"  /** One line. */\n  one: number;\n" +
		"  /**\n   * First.\n   *\n   * Second, with *\\/ inside.\n   */\n  many: number;\n}\n"
	if !strings.Contains(got, want) {
		t.Errorf("output lacks\n%s\ngot\n%s", want, got)
	}
	if !strings.Contains(got, "input: Thing;\n    output: Thing;") {
		t.Errorf("capability does not refer to the interface:\n%s", got)
	}
}

func TestNarrowingErrors(t *testing.T) {
	type rule struct {
		Session string `json:"session" gosolid:"enum=required|optional"`
		Plain   string `json:"plain"`
		Opt     string `json:"opt,omitempty" gosolid:"enum=a|b"`
		Mode    string `json:"mode" gosolid:"enum=x|y"`
	}
	type nested struct {
		Deep *string `json:"deep" gosolid:"nonnull=session:required"`
	}
	tests := []struct {
		name string
		rule reflect.Type
		ctx  reflect.Type
		want string
	}{
		{"unknown value", reflect.TypeFor[rule](), reflect.TypeFor[struct {
			V *string `json:"v" gosolid:"nonnull=session:admin"`
		}](), `context field v narrows on session="admin", which is not in its enum`},
		{"missing rule field", reflect.TypeFor[rule](), reflect.TypeFor[struct {
			V *string `json:"v" gosolid:"nonnull=nope:x"`
		}](), "rule field nope, which the rule does not have"},
		{"no enum", reflect.TypeFor[rule](), reflect.TypeFor[struct {
			V *string `json:"v" gosolid:"nonnull=plain:x"`
		}](), "rule field plain, which needs a gosolid enum tag"},
		{"optional rule field", reflect.TypeFor[rule](), reflect.TypeFor[struct {
			V *string `json:"v" gosolid:"nonnull=opt:a"`
		}](), "rule field opt, which must not be omitempty"},
		{"never null", reflect.TypeFor[rule](), reflect.TypeFor[struct {
			V string `json:"v" gosolid:"nonnull=session:required"`
		}](), "context field v is never null or missing"},
		{"two discriminants", reflect.TypeFor[rule](), reflect.TypeFor[struct {
			V *string `json:"v" gosolid:"nonnull=session:required"`
			W *string `json:"w" gosolid:"nonnull=mode:x"`
		}](), "narrow on both session and mode"},
		{"nested", reflect.TypeFor[rule](), reflect.TypeFor[struct {
			N nested `json:"n"`
		}](), "context field n.deep: gosolid nonnull applies only to top-level context fields"},
		{"in rule", reflect.TypeFor[struct {
			V *string `json:"v" gosolid:"nonnull=v:x"`
		}](), reflect.TypeFor[struct{}](), "rule field v: gosolid nonnull applies only to context fields"},
		{"enum on number", reflect.TypeFor[struct {
			N int `json:"n" gosolid:"enum=1|2"`
		}](), reflect.TypeFor[struct{}](), "field n: gosolid enum applies only to string fields"},
		{"bad option", reflect.TypeFor[struct {
			S string `json:"s" gosolid:"enum"`
		}](), reflect.TypeFor[struct{}](), `gosolid tag option "enum" is not key=value`},
		{"unknown option", reflect.TypeFor[struct {
			S string `json:"s" gosolid:"literal=x"`
		}](), reflect.TypeFor[struct{}](), `unknown gosolid tag option "literal"`},
		{"repeated value", reflect.TypeFor[struct {
			S string `json:"s" gosolid:"enum=a|a"`
		}](), reflect.TypeFor[struct{}](), `value "a" repeats`},
		{"empty value", reflect.TypeFor[struct {
			S string `json:"s" gosolid:"enum=a|"`
		}](), reflect.TypeFor[struct{}](), "empty value"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg := fakeRegistry{mws: []gosolid.MiddlewareInfo{{Name: "auth", Rule: tt.rule, Client: tt.ctx}}}
			_, err := codegen.Generate(reg)
			if err == nil || !strings.Contains(err.Error(), tt.want) {
				t.Errorf("err = %v, want %q", err, tt.want)
			}
		})
	}
}

func TestNarrowingInCapability(t *testing.T) {
	typ := reflect.TypeFor[struct {
		V *string `json:"v" gosolid:"nonnull=x:y"`
	}]()
	reg := fakeRegistry{caps: []gosolid.CapabilityInfo{{Name: "c", Kind: gosolid.KindLoader, Input: typ, Output: typ}}}
	_, err := codegen.Generate(reg)
	if err == nil || !strings.Contains(err.Error(), `capability "c": field v: gosolid nonnull applies only to middleware context fields`) {
		t.Errorf("err = %v", err)
	}
}

// A hand-built reference may name its target instead of counting levels.
func TestEmitRefByName(t *testing.T) {
	node := object("example.com/a", "Node")
	node.Fields = []codegen.Field{{Name: "next", Type: &codegen.Type{
		Kind: codegen.TypePointer, Elem: &codegen.Type{Kind: codegen.TypeRef, Name: "Node", PkgPath: "example.com/a"},
	}}}
	s := codegen.Schema{Capabilities: []codegen.CapabilitySchema{{Name: "node", Kind: gosolid.KindLoader, Output: node}}}
	if out := string(codegen.EmitSchema(s)); !strings.Contains(out, "next: Node | null;") {
		t.Errorf("got %s", out)
	}
}

func TestEmitFieldsWithoutType(t *testing.T) {
	out := object("example.com/p", "Labels",
		codegen.Field{Name: "quoted", Quoted: true},
		codegen.Field{Name: "mode", Enum: []string{"on", "off"}},
	)
	got := string(codegen.EmitSchema(codegen.Schema{Capabilities: []codegen.CapabilitySchema{
		{Name: "x", Kind: gosolid.KindLoader, Input: object("", ""), Output: out},
	}}))
	if !strings.Contains(got, "quoted: string;") || !strings.Contains(got, `mode: "on" | "off";`) {
		t.Errorf("missing field types in %s", got)
	}
}
