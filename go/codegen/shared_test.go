package codegen_test

import (
	"bytes"
	"encoding/json"
	"path/filepath"
	"testing"

	"github.com/lunarhue/gosolid/go/codegen"
	"github.com/lunarhue/gosolid/go/codegen/testdata/analyze/embedded"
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
