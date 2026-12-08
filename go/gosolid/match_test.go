package gosolid_test

import (
	"encoding/json"
	"slices"
	"testing"

	"github.com/lunarhue/gosolid/go/gosolid"
)

func TestMatchSharesNothing(t *testing.T) {
	r := route("project", "/projects/{id}", "id")
	r.Layouts = []string{"root.tsx"}
	r.Meta = map[string]json.RawMessage{"tag": json.RawMessage(`"page"`)}
	r.Data = map[string]gosolid.DataDescriptor{"p": {Capability: "project.get", Input: json.RawMessage(`{"id":{"$param":"id"}}`)}}
	mx := mustMatcher(t, manifest(r), gosolid.LayoutMeta("root.tsx", map[string]json.RawMessage{"tenant": json.RawMessage(`"acme"`)}))

	rm, ok, err := mx.Match("/projects/p1")
	if err != nil || !ok {
		t.Fatalf("Match = %v %v", ok, err)
	}
	rm.Params["id"] = "x"
	rm.Meta["tag"][1] = 'X'
	rm.Meta["tenant"][1] = 'X'
	rm.MetaOrder[0] = "x"
	rm.Route.Params[0] = "x"
	rm.Route.Layouts[0] = "x"
	rm.Route.Meta["tag"][1] = 'X'
	rm.Route.Meta["new"] = nil
	rm.Route.Data["p"].Input[0] = 'X'
	rm.Route.Data["q"] = gosolid.DataDescriptor{}

	again, _, _ := mx.Match("/projects/p1")
	if again.Params["id"] != "p1" ||
		string(again.Meta["tag"]) != `"page"` || string(again.Meta["tenant"]) != `"acme"` ||
		!slices.Equal(again.MetaOrder, []string{"tenant", "tag"}) ||
		!slices.Equal(again.Route.Params, []string{"id"}) ||
		!slices.Equal(again.Route.Layouts, []string{"root.tsx"}) ||
		string(again.Route.Meta["tag"]) != `"page"` || len(again.Route.Meta) != 1 ||
		string(again.Route.Data["p"].Input) != `{"id":{"$param":"id"}}` || len(again.Route.Data) != 1 {
		t.Errorf("changing a match changed the matcher: %+v", again)
	}
}
