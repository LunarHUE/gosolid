package codegen

import (
	"fmt"
	"strings"
)

// typeGraph links every type of a schema to the types its references stand
// for, and groups the types that have the same JSON shape.
type typeGraph struct {
	// types lists every type in the schema, in schema order.
	types []*Type
	// targets maps a reference to the type it stands for. It leaves out
	// references to types that get no name in TypeScript, which are unknown.
	targets map[*Type]*Type
	// cycles maps a reference to the types from its target down to the one
	// around the reference.
	cycles map[*Type][]*Type
	// output holds the types Go sends.
	output map[*Type]bool
	// classes numbers the shapes. Two types share a number if they have the
	// same Go name and nothing in their JSON differs, however far their
	// references are followed.
	classes map[*Type]int
}

func newTypeGraph(s Schema) *typeGraph {
	g := &typeGraph{
		targets: map[*Type]*Type{},
		cycles:  map[*Type][]*Type{},
		output:  map[*Type]bool{},
	}
	for _, c := range s.Capabilities {
		g.walk(c.Input, nil, false)
		g.walk(c.Output, nil, true)
	}
	for _, m := range s.Middlewares {
		g.walk(m.Rule, nil, false)
		g.walk(m.Context, nil, true)
	}
	g.classify()
	return g
}

// walk adds t and the types in it. outer holds the types around t.
func (g *typeGraph) walk(t *Type, outer []*Type, output bool) {
	if t == nil {
		return
	}
	g.types = append(g.types, t)
	if output {
		g.output[t] = true
	}
	if t.Kind == TypeRef {
		i := refIndex(t, outer)
		if i >= 0 && (interfaceBase(outer[i]) != "" || outer[i].Kind != TypeObject && exportedBase(outer[i]) != "") {
			g.targets[t] = outer[i]
			g.cycles[t] = append([]*Type(nil), outer[i:]...)
		}
		return
	}
	outer = append(outer, t)
	g.walk(t.Elem, outer, output)
	for _, f := range t.Fields {
		g.walk(f.Type, outer, output)
	}
}

// refIndex returns the index in outer of the type that ref stands for, or
// -1.
func refIndex(ref *Type, outer []*Type) int {
	if ref.Up > 0 {
		return max(len(outer)-ref.Up, -1)
	}
	for i := len(outer) - 1; i >= 0; i-- {
		o := outer[i]
		if o.Name == ref.Name && o.PkgPath == ref.PkgPath && (o.Kind == TypeObject || o.Name != "") {
			return i
		}
	}
	return -1
}

// classify fills in classes. It starts with one class per description of a
// type on its own, then splits classes whose members contain types of
// different classes until nothing splits.
func (g *typeGraph) classify() {
	g.classes = make(map[*Type]int, len(g.types))
	labels := make(map[*Type]string, len(g.types))
	for _, t := range g.types {
		labels[t] = shapeLabel(t)
	}
	for count := 0; ; {
		ids := map[string]int{}
		next := make(map[*Type]int, len(g.types))
		for _, t := range g.types {
			if g.targets[t] != nil {
				continue
			}
			var b strings.Builder
			fmt.Fprintf(&b, "%d %d", g.classes[t], g.class(t.Elem))
			for _, f := range t.Fields {
				if f.Quoted {
					// A string or null, whatever is inside.
					fmt.Fprintf(&b, " %t", f.Type.Kind == TypePointer)
					continue
				}
				fmt.Fprintf(&b, " %d", g.class(f.Type))
			}
			b.WriteString(" " + labels[t])
			key := b.String()
			if _, ok := ids[key]; !ok {
				ids[key] = len(ids) + 1
			}
			next[t] = ids[key]
		}
		g.classes = next
		if len(ids) == count {
			return
		}
		count = len(ids)
	}
}

// class returns the class of t, or of the type t stands for.
func (g *typeGraph) class(t *Type) int {
	if target := g.targets[t]; target != nil {
		t = target
	}
	return g.classes[t]
}

// rank orders the shapes of one Go type for naming.
func (g *typeGraph) rank(t *Type) int {
	switch {
	case !g.output[t]:
		return 2
	case t.Unaddressable:
		return 1
	}
	return 0
}

// shapeLabel describes t without the types it contains.
func shapeLabel(t *Type) string {
	var b strings.Builder
	fmt.Fprintf(&b, "%d %q %q;", t.Kind, t.PkgPath, t.Name)
	for _, f := range t.Fields {
		fmt.Fprintf(&b, "%q %t %t %q", f.Name, f.Optional, f.Quoted, f.Enum)
		if n := f.NonNullWhen; n != nil {
			fmt.Fprintf(&b, " %q %q", n.RuleField, n.Values)
		}
		b.WriteString(";")
	}
	return b.String()
}
