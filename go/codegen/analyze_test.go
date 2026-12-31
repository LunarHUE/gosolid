package codegen_test

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/lunarhue/gosolid/go/codegen"
	"github.com/lunarhue/gosolid/go/gosolid"
)

func analyze(t *testing.T, name string) (codegen.Schema, error) {
	t.Helper()
	return codegen.AnalyzeDir(filepath.Join("testdata", "analyze", name))
}

// The app fixture registers the same types as testApp, so static analysis
// and reflection must agree byte for byte once the analyzer's doc comments
// are dropped.
func TestAnalyzeMatchesGenerate(t *testing.T) {
	s, err := analyze(t, "app")
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range s.Calls {
		dropDocs(c.Input)
		dropDocs(c.Output)
	}
	for _, m := range s.Middlewares {
		dropDocs(m.Rule)
		dropDocs(m.Context)
	}
	want, err := os.ReadFile(filepath.Join("testdata", "server.gen.ts"))
	if err != nil {
		t.Fatal(err)
	}
	if got := codegen.EmitSchema(s); !bytes.Equal(got, want) {
		t.Errorf("analyzer output differs from the reflection golden:\n%s", got)
	}
}

func dropDocs(t *codegen.Type) {
	if t == nil {
		return
	}
	t.Doc = ""
	dropDocs(t.Elem)
	for i := range t.Fields {
		t.Fields[i].Doc = ""
		dropDocs(t.Fields[i].Type)
	}
}

func TestAnalyzeGolden(t *testing.T) {
	s, err := analyze(t, "app")
	if err != nil {
		t.Fatal(err)
	}
	checkGolden(t, filepath.Join("testdata", "analyze.gen.ts"), codegen.EmitSchema(s))
}

func field(t *testing.T, typ *codegen.Type, name string) codegen.Field {
	t.Helper()
	if typ == nil || typ.Kind != codegen.TypeObject {
		t.Fatalf("want an object with field %s, got %+v", name, typ)
	}
	for _, f := range typ.Fields {
		if f.Name == name {
			return f
		}
	}
	t.Fatalf("no field %s in %s", name, typ.Name)
	return codegen.Field{}
}

func TestAnalyzeSchema(t *testing.T) {
	s, err := analyze(t, "app")
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, c := range s.Calls {
		names = append(names, string(c.Kind)+":"+c.Name)
	}
	if got := strings.Join(names, " "); got != "loader:fleet.ids raw_loader:graphql loader:machine.get" {
		t.Errorf("calls = %s", got)
	}
	if len(s.Middlewares) != 3 || s.Middlewares[0].Name != "audit" || s.Middlewares[1].Name != "auth" || s.Middlewares[2].Name != "tenant" {
		t.Fatalf("middlewares = %+v", s.Middlewares)
	}

	fleet, gql, machine := s.Calls[0], s.Calls[1], s.Calls[2]
	if fleet.Input.Kind != codegen.TypeObject || len(fleet.Input.Fields) != 0 {
		t.Errorf("NewLoaderNoInput input = %+v, want struct{}", fleet.Input)
	}
	if fleet.Output.Kind != codegen.TypeSlice || fleet.Output.Elem.Kind != codegen.TypeString {
		t.Errorf("fleet.ids output = %+v", fleet.Output)
	}
	if !strings.HasSuffix(fleet.Pos.Filename, filepath.Join("app", "main.go")) || fleet.Pos.Line == 0 {
		t.Errorf("fleet.ids pos = %s", fleet.Pos)
	}
	if gql.Output.Kind != codegen.TypeUnknown || gql.Output.Name != "RawMessage" {
		t.Errorf("raw loader output = %+v", gql.Output)
	}
	if f := field(t, gql.Input, "query"); f.Doc != "Query is the GraphQL document." {
		t.Errorf("anonymous struct field doc = %q", f.Doc)
	}
	if f := field(t, gql.Input, "variables"); !f.Optional || f.Type.Kind != codegen.TypeMap || f.Type.Elem.Kind != codegen.TypeUnknown {
		t.Errorf("variables = %+v", f)
	}

	out := machine.Output
	if out.Name != "Machine" || !strings.HasPrefix(out.Doc, "Machine is one host in the fleet.\n\nIts fields") || !strings.HasSuffix(out.PkgPath, "testdata/analyze/app") {
		t.Errorf("machine output = %s %s %q", out.PkgPath, out.Name, out.Doc)
	}
	if f := field(t, out, "createdAt"); f.Type.Kind != codegen.TypeString || f.Type.Name != "Time" {
		t.Errorf("promoted createdAt = %+v", f.Type)
	}
	for _, f := range out.Fields {
		switch f.GoName {
		case "Hidden", "internal":
			t.Errorf("field %s should be skipped", f.GoName)
		}
	}
	if f := field(t, out, "id"); f.GoName != "ID" || f.Doc != "ID is the machine's stable identifier." {
		t.Errorf("id = %+v", f)
	}
	if f := field(t, out, "hostname"); f.Doc != "fully qualified" {
		t.Errorf("line comment doc = %q", f.Doc)
	}
	if f := field(t, out, "load"); !f.Optional || f.Type.Kind != codegen.TypeNumber {
		t.Errorf("load = %+v", f)
	}
	if f := field(t, out, "count"); !f.Quoted {
		t.Errorf("count should be quoted")
	}
	if f := field(t, out, "raw"); f.Type.Kind != codegen.TypeUnknown {
		t.Errorf("raw = %+v", f.Type)
	}
	if f := field(t, out, "blob"); f.Type.Kind != codegen.TypePointer || f.Type.Elem.Kind != codegen.TypeString {
		t.Errorf("[]byte = %+v", f.Type)
	}
	if f := field(t, out, "addr"); f.Type.Kind != codegen.TypeString || f.Type.Name != "IP" {
		t.Errorf("net.IP = %+v", f.Type)
	}
	if f := field(t, out, "children"); f.Type.Kind != codegen.TypeSlice || f.Type.Elem.Kind != codegen.TypeRef || f.Type.Elem.Name != "Machine" {
		t.Errorf("recursive children = %+v", f.Type)
	}
	if f := field(t, out, "grid"); f.Type.Kind != codegen.TypeArray || f.Type.Elem.Kind != codegen.TypeSlice {
		t.Errorf("grid = %+v", f.Type)
	}
	field(t, out, "odd-name")
	field(t, out, "NoTag")

	owner := field(t, out, "owner").Type
	if owner.Kind != codegen.TypePointer {
		t.Fatalf("owner = %+v", owner)
	}
	viewer := owner.Elem
	if viewer.Doc != "Viewer is the signed-in user." {
		t.Errorf("doc from imported package = %q", viewer.Doc)
	}
	if f := field(t, viewer, "email"); f.Doc != "Email is the viewer's login." {
		t.Errorf("field doc from imported package = %q", f.Doc)
	}

	if audit := s.Middlewares[0]; audit.Context != nil || audit.Rule == nil || audit.Rule.Name != "AuditRule" {
		t.Errorf("NoClient middleware = %+v", audit)
	}
	mw := s.Middlewares[1]
	if f := field(t, mw.Rule, "session"); f.Type.Kind != codegen.TypeString || strings.Join(f.Enum, "|") != "required|optional|admin" {
		t.Errorf("rule session = %+v", f)
	}
	viewerField := field(t, mw.Context, "viewer")
	if mw.Context.Name != "AuthCtx" || viewerField.Type.Kind != codegen.TypePointer {
		t.Errorf("context = %+v", mw.Context)
	}
	if n := viewerField.NonNullWhen; n == nil || n.RuleField != "session" || strings.Join(n.Values, "|") != "required|admin" {
		t.Errorf("viewer narrowing = %+v", n)
	}
}

// Each function's kind matches what the running app reports, except where the
// analyzer can't see the constructor call and goes by the output type.
func TestAnalyzeKinds(t *testing.T) {
	s, err := analyze(t, "kinds")
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]gosolid.FuncKind{
		"func.default":   gosolid.KindLoader,
		"func.raw":       gosolid.KindRawLoader,
		"func.typeargs":  gosolid.KindRawLoader,
		"loader":         gosolid.KindLoader,
		"loader.json":    gosolid.KindLoader,
		"loader.noinput": gosolid.KindLoader,
		"loader.raw":     gosolid.KindRawLoader,
		"raw":            gosolid.KindRawLoader,
		"raw.variable":   gosolid.KindRawLoader,
		"json.variable":  gosolid.KindLoader,
		"hidden":         gosolid.KindLoader,
		"hidden.json":    gosolid.KindRawLoader,
		"reassigned":     gosolid.KindRawLoader,
	}
	for _, c := range s.Calls {
		if c.Kind != want[c.Name] {
			t.Errorf("%s: kind = %q, want %q", c.Name, c.Kind, want[c.Name])
		}
		delete(want, c.Name)
	}
	if len(want) != 0 {
		t.Errorf("missing calls: %v", want)
	}
}

func TestAnalyzeErrors(t *testing.T) {
	tests := []struct {
		pkg  string
		want []string
	}{
		{"dynname", []string{
			filepath.Join("dynname", "main.go") + ":13:13: call name must be a constant string",
		}},
		{"erased", []string{
			filepath.Join("erased", "main.go") + `:12:22: call "count": the argument has static type gosolid.Endpoint`,
			filepath.Join("erased", "main.go") + `:14:13: call "count" is already registered at `,
		}},
		{"badtag", []string{
			filepath.Join("badtag", "main.go") + `:21:2: middleware "auth": context field viewer narrows on session="admin", which is not in its enum`,
		}},
		{"generic", []string{
			filepath.Join("generic", "main.go") + `:10:22: call "value" output: type parameter T has no static type`,
			filepath.Join("generic", "main.go") + `:19:23: call "events" output: type chan int is not JSON-encodable`,
		}},
	}
	for _, tt := range tests {
		t.Run(tt.pkg, func(t *testing.T) {
			_, err := analyze(t, tt.pkg)
			if err == nil {
				t.Fatal("want error")
			}
			for _, w := range tt.want {
				if !strings.Contains(err.Error(), w) {
					t.Errorf("error %q\ndoes not contain %q", err, w)
				}
			}
		})
	}
}

func TestAnalyzeDirNotAPackage(t *testing.T) {
	if _, err := codegen.AnalyzeDir(t.TempDir()); err == nil {
		t.Error("want error for a directory with no Go files")
	}
}

func TestSchemaOf(t *testing.T) {
	s, err := codegen.SchemaOf(testApp())
	if err != nil {
		t.Fatal(err)
	}
	if len(s.Calls) != 3 || s.Calls[2].Kind != gosolid.KindLoader {
		t.Fatalf("calls = %+v", s.Calls)
	}
	out := s.Calls[2].Output
	if out.Name != "Machine" || field(t, out, "count").Quoted != true {
		t.Errorf("machine output = %+v", out)
	}
}
