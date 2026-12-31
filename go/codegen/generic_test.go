package codegen_test

import (
	"maps"
	"path/filepath"
	"testing"

	"github.com/lunarhue/gosolid/go/codegen"
	"github.com/lunarhue/gosolid/go/codegen/testdata/analyze/generics"
	active "github.com/lunarhue/gosolid/go/codegen/testdata/analyze/grow/active"
	age "github.com/lunarhue/gosolid/go/codegen/testdata/analyze/grow/age"
	base "github.com/lunarhue/gosolid/go/codegen/testdata/analyze/grow/base"
	email "github.com/lunarhue/gosolid/go/codegen/testdata/analyze/grow/email"
	"github.com/lunarhue/gosolid/go/gosolid"
)

// A new field in User must not move the name of Page[User] or Page[Order].
func TestGenericNamesIgnoreFields(t *testing.T) {
	for _, tt := range []struct {
		pkg      string
		register func(*gosolid.App)
		user     string
	}{
		{"base", base.Register, "id: string;"},
		{"age", age.Register, "id: string; age: number;"},
		{"active", active.Register, "id: string; active: boolean;"},
		{"email", email.Register, "id: string; email: string;"},
	} {
		t.Run(tt.pkg, func(t *testing.T) {
			want := map[string]string{
				"User":      tt.user,
				"Order":     "number: string;",
				"UserPage":  "items: User[] | null; total: number;",
				"OrderPage": "items: Order[] | null; total: number;",
			}
			var first string
			for gen, s := range ownerSchemas(t, filepath.Join("grow", tt.pkg), tt.register) {
				out := string(codegen.EmitSchema(s))
				if got := interfaces(out); !maps.Equal(got, want) {
					t.Errorf("%s:\ngot  %v\nwant %v", gen, got, want)
				}
				if first == "" {
					first = out
				}
				if out != first {
					t.Errorf("%s: output differs from another generator's:\n%s\n%s", gen, out, first)
				}
			}
		})
	}
}

// Names carry the type arguments in the same syntax from both generators.
func TestGenericTypeNames(t *testing.T) {
	schemas := ownerSchemas(t, "generics", generics.Register)
	want := schemas["reflect"].Capabilities
	got := schemas["analyze"].Capabilities
	if len(got) != len(want) {
		t.Fatalf("got %d capabilities, want %d", len(got), len(want))
	}
	const pkg = "github.com/lunarhue/gosolid/go/codegen/testdata/analyze/generics"
	names := map[string]string{
		"page.byte":  "Page[uint8]",
		"page.dot":   "Page[" + pkg + "/dot.v1.User]",
		"page.map":   "Page[map[string]*" + pkg + ".User]",
		"pair.order": "Pair[string," + pkg + ".Order]",
	}
	for i, c := range want {
		if c.Output.Name != got[i].Output.Name {
			t.Errorf("%s:\nreflect %s\nanalyze %s", c.Name, c.Output.Name, got[i].Output.Name)
		}
		if name, ok := names[c.Name]; ok && c.Output.Name != name {
			t.Errorf("%s: name is %s, want %s", c.Name, c.Output.Name, name)
		}
	}
}
