package codegen_test

import (
	"bytes"
	"encoding/json"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/lunarhue/gosolid/go/codegen"
	"github.com/lunarhue/gosolid/go/codegen/testdata/analyze/embedded"
	"github.com/lunarhue/gosolid/go/codegen/testdata/analyze/generics"
	"github.com/lunarhue/gosolid/go/codegen/testdata/analyze/integrated"
	"github.com/lunarhue/gosolid/go/codegen/testdata/analyze/recursive"
	"github.com/lunarhue/gosolid/go/codegen/testdata/analyze/wire"
	"github.com/lunarhue/gosolid/go/gosolid"
)

// Reflection and static analysis read the same package here, so both must
// write the same golden file.
func TestSharedFixtures(t *testing.T) {
	tests := []struct {
		pkg      string
		register func(*gosolid.App)
	}{
		{"embedded", embedded.Register},
		{"generics", generics.Register},
		{"integrated", integrated.Register},
		{"recursive", recursive.Register},
		{"wire", wire.Register},
	}
	for _, tt := range tests {
		golden := filepath.Join("testdata", tt.pkg+".gen.ts")
		t.Run(tt.pkg+"/reflect", func(t *testing.T) {
			app, err := gosolid.New()
			if err != nil {
				t.Fatal(err)
			}
			tt.register(app)
			got, err := codegen.Generate(app)
			if err != nil {
				t.Fatal(err)
			}
			checkGolden(t, golden, got)
		})
		t.Run(tt.pkg+"/analyze", func(t *testing.T) {
			s, err := analyze(t, tt.pkg)
			if err != nil {
				t.Fatal(err)
			}
			for _, c := range s.Capabilities {
				dropDocs(c.Input)
				dropDocs(c.Output)
			}
			for _, m := range s.Middlewares {
				dropDocs(m.Rule)
				dropDocs(m.Context)
			}
			checkGolden(t, golden, codegen.EmitSchema(s))
		})
	}
}

// The fixtures' JSON, to compare with the types in the golden files.
func TestSharedFixtureJSON(t *testing.T) {
	tests := []struct {
		name string
		val  any
		want string
	}{
		{"self embedding", embedded.Node{Node: &embedded.Node{Title: "inner"}, Title: "root"}, `{"title":"root"}`},
		{"mutual embedding", embedded.A{B: &embedded.B{Name: "b"}, Title: "root"}, `{"name":"b","title":"root"}`},
		{"generic embedding", embedded.List[string]{Items: []string{"x"}}, `{"items":["x"]}`},
		{"tagged embedding", embedded.Tree{Title: "root"}, `{"parent":null,"next":null,"title":"root"}`},
		{"map", recursive.Dir{"src": {"lib": nil}}, `{"src":{"lib":null}}`},
		{"slice", recursive.Tree{{}, {{}}}, `[[],[[]]]`},
		{"two maps", recursive.A{"b": {"a": nil}}, `{"b":{"a":null}}`},
		{"map of pointers", recursive.PtrDir{"x": {"y": nil}}, `{"x":{"y":null}}`},
		{"array of pointers", recursive.Pair{{}, nil}, `[[null,null],null]`},
		{"slice of maps", recursive.ListMap{{"x": nil}, nil}, `[{"x":null},null]`},
		{"generic map", recursive.Index[int]{"x": {}}, `{"x":{}}`},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := json.Marshal(tt.val)
			if err != nil {
				t.Fatal(err)
			}
			if !bytes.Equal(got, []byte(tt.want)) {
				t.Errorf("got %s, want %s", got, tt.want)
			}
		})
	}
}

type selfPointer *selfPointer

// A pointer that points only to itself has no useful value.
func TestGenerateSelfPointer(t *testing.T) {
	typ := reflect.TypeFor[selfPointer]()
	reg := fakeRegistry{caps: []gosolid.CapabilityInfo{{Name: "x", Kind: gosolid.KindLoader, Output: typ}}}
	_, err := codegen.Generate(reg)
	want := `capability "x" output: type codegen_test.selfPointer points only to itself`
	if err == nil || err.Error() != want {
		t.Errorf("err = %v, want %q", err, want)
	}
}

func TestAnalyzeSelfPointer(t *testing.T) {
	_, err := analyze(t, "selfpointer")
	if err == nil || !strings.Contains(err.Error(), `capability "x" output: type `) || !strings.Contains(err.Error(), "selfpointer.P points only to itself") {
		t.Errorf("err = %v", err)
	}
}
