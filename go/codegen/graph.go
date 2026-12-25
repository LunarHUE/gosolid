package codegen

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"strings"
)

// typeGraph links every type of a schema to the types its references stand
// for, and compares their JSON shapes.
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

// named lists the types that get an interface or an alias.
func (g *typeGraph) named() []*Type {
	aliased := map[*Type]bool{}
	for _, target := range g.targets {
		aliased[target] = true
	}
	var out []*Type
	for _, t := range g.types {
		// Only a map, slice or array that something refers to needs an alias.
		if interfaceBase(t) != "" || t.Kind != TypeObject && aliased[t] {
			out = append(out, t)
		}
	}
	return out
}

// histories hashes the shape of every type. Entry i of a history covers the
// types up to i levels in, following references, so it depends on nothing
// else in the schema. Two types whose last entries are equal have the same Go
// name and the same JSON at every depth. If asWritten is set, the type of a
// quoted or enum field counts only for whether it can be null, since that is
// all TypeScript shows of it.
func (g *typeGraph) histories(asWritten bool) map[*Type][]string {
	hist := make(map[*Type][]string, len(g.types))
	labels := make(map[*Type]string, len(g.types))
	for _, t := range g.types {
		labels[t] = shapeLabel(t)
	}
	for round, count := 0, 0; ; round++ {
		// Every round hashes only what the one before found.
		child := func(t *Type) string {
			if target := g.targets[t]; target != nil {
				t = target
			}
			if t == nil || round == 0 {
				return ""
			}
			return hist[t][round-1]
		}
		distinct := map[string]bool{}
		for _, t := range g.types {
			if g.targets[t] != nil || len(hist[t]) > round {
				continue
			}
			var b strings.Builder
			fmt.Fprintf(&b, "%s %s", labels[t], child(t.Elem))
			for _, f := range t.Fields {
				if asWritten && (f.Quoted || len(f.Enum) > 0) {
					fmt.Fprintf(&b, " %t", f.Type != nil && f.Type.Kind == TypePointer)
				} else {
					b.WriteString(" " + child(f.Type))
				}
			}
			h := hash(b.String())
			hist[t] = append(hist[t], h)
			distinct[h] = true
		}
		if len(distinct) == count {
			return hist
		}
		count = len(distinct)
	}
}

func hash(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:16])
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
