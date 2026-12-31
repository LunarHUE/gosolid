package codegen

import (
	"cmp"
	"maps"
	"slices"
	"strings"
)

// A patch release must not move an exported name from one Go type to
// another, and neither may a change to a type's fields. Releases up to 0.3.3 named types by a hash of their shape, and
// they gave each Go type the same shape for inputs and outputs. namer works
// out the names those releases would write for an app, by reducing its types
// the old way, and stores them in [Type.Idents] for the emitter to keep. The
// instances of a generic type are the exception: the hash covered the fields
// of their type arguments, so a new field could swap two names. Those get the
// names that tsNames picks.

// goTypes is what namer needs to know about a generator's types.
type goTypes[T any] struct {
	oldShape func(T) oldShape[T]
	fields   func(T) []structField[T]
	same     func(a, b T) bool
	isScalar func(T) bool
}

// oldShape is the shape releases up to 0.3.3 gave a Go type, without its
// fields. Types that they rejected are TypeUnknown.
type oldShape[T any] struct {
	name, pkgPath string
	kind          TypeKind
	elem          T
}

// goNode is an occurrence of a Go type in a schema.
type goNode[T any] struct {
	goType T
	typ    *Type
}

type namer[T any] struct {
	goTypes[T]
	// old holds the old shapes of the endpoints' types and oldNodes the
	// types in them.
	old      Schema
	oldNodes []goNode[T]
	// nodes holds the types of the schema being built.
	nodes []goNode[T]
	seen  []goNode[T]
}

// add records that t became typ in the new schema.
func (n *namer[T]) add(t T, typ *Type) {
	if exportedBase(typ) != "" {
		n.nodes = append(n.nodes, goNode[T]{t, typ})
	}
}

// root records an endpoint's input, output, rule or context.
func (n *namer[T]) root(t T) {
	n.old.Capabilities = append(n.old.Capabilities, CapabilitySchema{Input: n.typ(t)})
}

func (n *namer[T]) typ(t T) *Type {
	s := n.oldShape(t)
	out := &Type{Kind: s.kind, Name: s.name, PkgPath: s.pkgPath}
	switch s.kind {
	case TypePointer, TypeSlice, TypeArray, TypeMap, TypeObject:
	default:
		return out
	}
	for _, o := range slices.Backward(n.seen) {
		// A cycle through a struct ended at the struct.
		if s.kind != TypeObject && (s.name == "" || o.typ.Kind == TypeObject) {
			break
		}
		if n.same(o.goType, t) {
			out.Kind = TypeRef
			return out
		}
	}
	node := goNode[T]{t, out}
	n.oldNodes = append(n.oldNodes, node)
	n.seen = append(n.seen, node)
	defer func() { n.seen = n.seen[:len(n.seen)-1] }()
	if s.kind == TypeObject {
		n.structFields(out, t)
	} else {
		out.Elem = n.typ(s.elem)
	}
	return out
}

// structFields adds the fields of struct t to out: an outer field wins over
// a promoted one, and then the first one wins.
func (n *namer[T]) structFields(out *Type, t T) {
	index := map[string]int{}
	walked := []T{t}
	var walk func(t T, depth int)
	walk = func(t T, depth int) {
		for _, sf := range n.fields(t) {
			jsonTag := sf.tag.Get("json")
			tag := parseJSONTag(jsonTag)
			if tag.skip {
				continue
			}
			// The name was not checked.
			tag.name, _, _ = strings.Cut(jsonTag, ",")
			if sf.embedded && sf.isStruct && tag.name == "" {
				if !slices.ContainsFunc(walked, func(w T) bool { return n.same(w, sf.base) }) {
					walked = append(walked, sf.base)
					walk(sf.base, depth+1)
				}
				continue
			}
			if !sf.exported {
				continue
			}
			f := Field{
				Name:     cmp.Or(tag.name, sf.name),
				Optional: tag.optional,
				Quoted:   tag.quoted && n.isScalar(sf.typ),
				Type:     n.typ(sf.typ),
			}
			// A bad tag fails in the generator itself.
			_ = applyGosolidTag(&f, sf.tag.Get("gosolid"), enumRule{})
			i, ok := index[f.Name]
			switch {
			case !ok:
				index[f.Name] = len(out.Fields)
				out.Fields = append(out.Fields, f)
			case depth == 0:
				out.Fields[i] = f
			}
		}
	}
	walk(t, 0)
}

// finish sets Instance and Idents on every type passed to add.
func (n *namer[T]) finish() {
	type goType struct {
		t      T
		idents []string
	}
	type name struct{ name, pkgPath string }
	all := map[name][]*goType{}
	find := func(node goNode[T]) (*goType, int) {
		k := name{exportedBase(node.typ), node.typ.PkgPath}
		for i, g := range all[k] {
			if n.same(g.t, node.goType) {
				return g, i + 1
			}
		}
		g := &goType{t: node.goType}
		all[k] = append(all[k], g)
		return g, len(all[k])
	}
	nodeOf := make(map[*Type]goNode[T], len(n.oldNodes))
	for _, node := range n.oldNodes {
		nodeOf[node.typ] = node
	}
	for _, o := range oldIdents(newTypeGraph(n.old)) {
		for _, t := range o.types {
			if g, _ := find(nodeOf[t]); !slices.Contains(g.idents, o.ident) {
				g.idents = append(g.idents, o.ident)
			}
		}
	}
	for _, node := range n.nodes {
		g, i := find(node)
		node.typ.Instance, node.typ.Idents = i, g.idents
	}
}

// oldIdent is a name and the types that had it.
type oldIdent struct {
	ident string
	types []*Type
}

// oldIdents names the types in g like releases up to 0.3.3: in order of name,
// package path and fingerprint. Names that start with type arguments come
// last, so they don't take one from another type.
func oldIdents(g *typeGraph) []oldIdent {
	type key struct {
		tsName
		pkgPath, fp string
	}
	fps := fingerprints{}
	types := map[key][]*Type{}
	named := g.named()
	names := tsNames(named)
	for _, t := range named {
		k := key{names[t], t.PkgPath, fps.of(t)}
		types[k] = append(types[k], t)
	}
	keys := slices.SortedFunc(maps.Keys(types), func(a, b key) int {
		return cmp.Or(a.compare(b.tsName), cmp.Compare(a.pkgPath, b.pkgPath), cmp.Compare(a.args, b.args), cmp.Compare(a.fp, b.fp))
	})
	taken := reservedIdents()
	out := make([]oldIdent, len(keys))
	for i, k := range keys {
		ident := pickIdent(k.name, k.pkgPath, func(c string) bool { return !taken[c] })
		taken[ident] = true
		out[i] = oldIdent{ident, types[k]}
	}
	return out
}

// reservedIdents returns the names no Go type can take.
func reservedIdents() map[string]bool {
	return map[string]bool{"Record": true, capabilitiesIdent: true, middlewareIdent: true}
}

// instance identifies a Go type in a schema. group is set only for a type
// from a hand-built schema without an Instance, whose shapes can't be told
// apart from other types.
type instance struct {
	name, pkgPath string
	n             int
	group         *shapeGroup
}

// shapeGroup is the types that share one interface or alias.
type shapeGroup struct {
	tsName
	pkgPath string
	types   []*Type
	// history orders groups. See [typeGraph.histories].
	history []string
	ident   string
}

// nameShapes groups the named types of g and names each group. Every Go
// type first gets its old name back, for the shape Go sends or else the
// first in order. Only then do the other shapes get names, so they can't
// take one from another type.
func nameShapes(g *typeGraph) []*shapeGroup {
	named := g.named()
	groups, groupOf := groupShapes(g, named)

	idents := map[*Type][]string{}
	for _, t := range named {
		if len(t.Idents) > 0 {
			idents[t] = t.Idents
		}
	}
	if len(idents) == 0 {
		for _, o := range oldIdents(g) {
			for _, t := range o.types {
				idents[t] = []string{o.ident}
			}
		}
	}

	// Pick the primary shape of each Go type.
	type shape struct {
		group *shapeGroup
		rank  int
	}
	better := func(a, b shape) bool {
		return cmp.Or(cmp.Compare(a.rank, b.rank), slices.Compare(a.group.history, b.group.history)) < 0
	}
	instanceOf := func(t *Type) instance {
		in := instance{name: exportedBase(t), pkgPath: t.PkgPath, n: t.Instance}
		if t.Instance == 0 {
			in.group = groupOf[t]
		}
		return in
	}
	primary := map[instance]shape{}
	for _, t := range named {
		in, s := instanceOf(t), shape{groupOf[t], g.rank(t)}
		if best, ok := primary[in]; !ok || better(s, best) {
			primary[in] = s
		}
	}

	// Give each old name to the first primary shape that had it.
	owner := map[string]*shapeGroup{}
	reserved := reservedIdents()
	own := map[*shapeGroup][]string{}
	for _, t := range named {
		for _, ident := range idents[t] {
			reserved[ident] = true
			own[groupOf[t]] = append(own[groupOf[t]], ident)
		}
		if len(idents[t]) == 0 {
			continue
		}
		p, first := primary[instanceOf(t)].group, idents[t][0]
		if o := owner[first]; o == nil || slices.Compare(p.history, o.history) < 0 {
			owner[first] = p
		}
	}
	used := map[string]bool{}
	for _, ident := range slices.SortedFunc(maps.Keys(owner), func(a, b string) int {
		plain := func(s string) int { return btoi(owner[s].name != s) }
		return cmp.Or(cmp.Compare(plain(a), plain(b)), cmp.Compare(a, b))
	}) {
		if o := owner[ident]; o.ident == "" {
			o.ident = ident
			used[ident] = true
		}
	}

	// Name the rest: primary shapes that share an old name with another
	// type or have none, then the other shapes.
	isPrimary := map[*shapeGroup]bool{}
	for _, s := range primary {
		isPrimary[s.group] = true
	}
	slices.SortFunc(groups, func(a, b *shapeGroup) int {
		return cmp.Or(-cmp.Compare(btoi(isPrimary[a]), btoi(isPrimary[b])),
			a.compare(b.tsName), cmp.Compare(a.pkgPath, b.pkgPath), cmp.Compare(a.args, b.args),
			slices.Compare(a.history, b.history))
	})
	for _, s := range groups {
		if s.ident != "" {
			continue
		}
		s.ident = pickIdent(s.name, s.pkgPath, func(c string) bool {
			return !used[c] && (!reserved[c] || slices.Contains(own[s], c))
		})
		used[s.ident] = true
	}
	return groups
}

// groupShapes groups the types that have the same shape. The shapes of one
// Go type also share a group if TypeScript shows no difference, because they
// differ only inside quoted or enum fields.
func groupShapes(g *typeGraph, named []*Type) ([]*shapeGroup, map[*Type]*shapeGroup) {
	type writtenKey struct {
		name, pkgPath string
		n             int
		shape         string
	}
	shapes, written := g.histories(false), g.histories(true)
	names := tsNames(named)
	last := func(h []string) string { return h[len(h)-1] }
	byShape := map[string]*shapeGroup{}
	byWritten := map[writtenKey]*shapeGroup{}
	groupOf := map[*Type]*shapeGroup{}
	for _, t := range named {
		s := byShape[last(shapes[t])]
		if s == nil {
			s = &shapeGroup{tsName: names[t], pkgPath: t.PkgPath, history: shapes[t]}
			byShape[last(shapes[t])] = s
		}
		s.types = append(s.types, t)
		groupOf[t] = s
	}
	for _, t := range named {
		if t.Instance == 0 {
			continue
		}
		s, k := groupOf[t], writtenKey{exportedBase(t), t.PkgPath, t.Instance, last(written[t])}
		into := byWritten[k]
		if into == nil {
			byWritten[k] = s
			continue
		}
		if into == s {
			continue
		}
		for _, moved := range s.types {
			groupOf[moved] = into
		}
		into.types = append(into.types, s.types...)
		if slices.Compare(s.history, into.history) < 0 {
			into.history = s.history
		}
		for k, other := range byWritten {
			if other == s {
				byWritten[k] = into
			}
		}
	}
	var groups []*shapeGroup
	for _, t := range named {
		if s := groupOf[t]; !slices.Contains(groups, s) {
			groups = append(groups, s)
		}
	}
	return groups, groupOf
}
