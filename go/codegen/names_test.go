package codegen_test

import (
	"encoding/json"
	"maps"
	"reflect"
	"regexp"
	"strings"
	"testing"

	"github.com/lunarhue/gosolid/go/codegen"
	"github.com/lunarhue/gosolid/go/codegen/testdata/analyze/cycle"
	"github.com/lunarhue/gosolid/go/codegen/testdata/analyze/cyclemore"
	"github.com/lunarhue/gosolid/go/codegen/testdata/analyze/owners"
	xmodels "github.com/lunarhue/gosolid/go/codegen/testdata/analyze/owners/x/models"
	"github.com/lunarhue/gosolid/go/gosolid"
)

var interfaceRE = regexp.MustCompile(`(?s)export interface (\w+) \{\n(.*?)\n\}`)

// interfaces returns the body of every interface for a Go type in out, by
// name and without line breaks.
func interfaces(out string) map[string]string {
	got := map[string]string{}
	for _, m := range interfaceRE.FindAllStringSubmatch(out, -1) {
		if !strings.HasPrefix(m[1], "Gosolid") {
			got[m[1]] = strings.Join(strings.Fields(m[2]), " ")
		}
	}
	return got
}

// ownerSchemas returns a fixture's schema from both generators, with and
// without a trip through JSON.
func ownerSchemas(t *testing.T, name string, register func(*gosolid.App)) map[string]codegen.Schema {
	t.Helper()
	app, err := gosolid.New()
	if err != nil {
		t.Fatal(err)
	}
	register(app)
	reflected, err := codegen.SchemaOf(app)
	if err != nil {
		t.Fatal(err)
	}
	analyzed, err := analyze(t, name)
	if err != nil {
		t.Fatal(err)
	}
	out := map[string]codegen.Schema{"reflect": reflected, "analyze": analyzed}
	for gen, s := range maps.Clone(out) {
		data, err := json.Marshal(s)
		if err != nil {
			t.Fatal(err)
		}
		var back codegen.Schema
		if err := json.Unmarshal(data, &back); err != nil {
			t.Fatal(err)
		}
		out[gen+" from JSON"] = back
	}
	return out
}

// Types that share a name keep the names that commit 44d3a2c, before inputs
// had shapes of their own, gave them. The analyzer doesn't put type
// arguments in Name, so the two generators order generic instances
// differently.
func TestNameOwners(t *testing.T) {
	pages := map[string]string{
		"reflect": "HEDACBFG",
		"analyze": "BCDAGHFE",
	}
	boxes := map[string]string{"boxInt": "OwnersBox", "boxString": "Box"}
	for name, s := range ownerSchemas(t, "owners", owners.Register) {
		gen, _, _ := strings.Cut(name, " ")
		out := string(codegen.EmitSchema(s))
		got := interfaces(out)
		want := map[string]string{
			"Filter":       "level: string;",
			"ModelsFilter": "query: string;",
			"Filter2":      "level: number;",
			"Phantom":      "id: string;",
			"Box":          "v: string;",
			"OwnersBox":    "v: string;",
			"ModeRule":     `mode: "on" | "off"; ptr: "on" | "off" | null;`,
			"ModeCtx":      "user: string | null;",
			"NumberInput":  `n: "1" | "2";`,
			"Fa":           "a: string | null;",
			"Fb":           "b: string | null;",
			"Fc":           "c: number;",
			"Fd":           "d: string;",
			"OwnersFd":     "d: number;",
			"Fe":           "e: string | null;",
			"Ff":           "g?: string; f: string;",
			"Fg":           "g: string;",
			"Fh":           "h: string;",
		}
		if gen == "reflect" {
			want["OwnersPhantom"] = "id: string;"
		}
		for i, name := range []string{"Page", "OwnersPage", "Page2", "Page3", "Page4", "Page5", "Page6", "Page7"} {
			want[name] = "items: F" + strings.ToLower(pages[gen][i:i+1]) + "[] | null;"
		}
		want["Page8"] = "items: OwnersFd[] | null;"
		if !maps.Equal(got, want) {
			t.Errorf("%s:\ngot  %v\nwant %v", name, got, want)
		}
		for c, box := range boxes {
			line := `  "` + c + "\": {\n    kind: \"loader\";\n    input: " + box + ";\n    output: " + box + ";\n"
			if !strings.Contains(out, line) {
				t.Errorf("%s: output lacks %s", name, line)
			}
		}
		if want := `rule: ModeRule & { mode: "on" };`; !strings.Contains(out, want) {
			t.Errorf("%s: output lacks %s", name, want)
		}
	}
}

// Another loader of a type the app already sends must not move a name.
func TestNamesInCycle(t *testing.T) {
	less := ownerSchemas(t, "cycle", cycle.Register)
	for gen, s := range ownerSchemas(t, "cyclemore", cyclemore.Register) {
		got, want := interfaces(string(codegen.EmitSchema(s))), interfaces(string(codegen.EmitSchema(less[gen])))
		if !maps.Equal(got, want) {
			t.Errorf("%s:\ngot  %v\nwant %v", gen, got, want)
		}
		if got["Node"] != "val: Fa; kid: Kid | null;" && got["Node"] != "val: Fa; kid: NodesKid | null;" {
			t.Errorf("%s: Node is %q, want the one of Fa", gen, got["Node"])
		}
		if len(got) != 6 {
			t.Errorf("%s: got %d interfaces, want 6: %v", gen, len(got), got)
		}
	}
}

func TestModeInput(t *testing.T) {
	app, err := gosolid.New()
	if err != nil {
		t.Fatal(err)
	}
	owners.Register(app)
	schemas := ownerSchemas(t, "owners", owners.Register)
	for input, ok := range map[string]bool{
		`{"mode":"on","ptr":"off"}`: true,
		`{"mode":"off","ptr":null}`: true,
		`{"mode":"x","ptr":null}`:   false,
		`{"mode":1,"ptr":null}`:     false,
		`{"mode":"on","ptr":"x"}`:   false,
	} {
		if err := call(app, "mode", input); (err == nil) != ok {
			t.Errorf("Go decodes %s with error %v, want ok = %t", input, err, ok)
		}
		for gen, s := range schemas {
			if err := conforms(capability(t, s, "mode").Input, parseJSON(t, input)); (err == nil) != ok {
				t.Errorf("%s: %s: type check says %v, want ok = %t", gen, input, err, ok)
			}
		}
	}
}

// An enum still needs values that are strings in JSON.
func TestEnumNeedsStrings(t *testing.T) {
	type number struct {
		N int `json:"n" gosolid:"enum=a|b"`
	}
	type pointer struct {
		S *string `json:"s" gosolid:"enum=a|b"`
	}
	type jsonNumber struct {
		N json.Number `json:"n" gosolid:"enum=1|2"`
	}
	type textOnly struct {
		F owners.Fd     `json:"f"`
		L xmodels.Level `json:"l" gosolid:"enum=low|high"`
	}
	for _, c := range []gosolid.CapabilityInfo{
		{Input: reflect.TypeFor[number]()},
		{Output: reflect.TypeFor[number]()},
		{Input: reflect.TypeFor[pointer]()},
		{Output: reflect.TypeFor[pointer]()},
		{Output: reflect.TypeFor[jsonNumber]()},
		{Input: reflect.TypeFor[textOnly]()},
	} {
		c.Name, c.Kind = "x", gosolid.KindLoader
		_, err := codegen.Generate(fakeRegistry{caps: []gosolid.CapabilityInfo{c}})
		if err == nil || !strings.HasSuffix(err.Error(), "gosolid enum applies only to string fields") {
			t.Errorf("%v %v: err = %v", c.Input, c.Output, err)
		}
	}
}
