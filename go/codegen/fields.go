package codegen

import (
	"cmp"
	"reflect"
	"slices"
	"strings"
)

// structField is a struct field as either generator sees it. T is the
// generator's type representation.
type structField[T any] struct {
	name     string
	tag      reflect.StructTag
	typ      T
	doc      string
	exported bool
	embedded bool
	// base is typ, or the type it points to if typ is an unnamed pointer.
	base    T
	pointer bool
	// isStruct reports whether base is a struct.
	isStruct bool
}

// selectedField is a field encoding/json encodes, with its parsed tag.
type selectedField[T any] struct {
	structField[T]
	json jsonTag
	// index is the path to the field through embedded structs.
	index []int
	// viaPointer is set if the path goes through an embedded pointer.
	// encoding/json leaves the field out when that pointer is nil.
	viaPointer bool
	// undecodable is set if the field is, or is reached through, an embedded
	// pointer to an unexported struct. encoding/json can't allocate one, so
	// sending the field makes json.Unmarshal fail or panic.
	undecodable bool
}

func (f selectedField[T]) jsonName() string {
	return cmp.Or(f.json.name, f.name)
}

// field returns the parts of the schema field that don't need its type.
func (f selectedField[T]) field() Field {
	return Field{Name: f.jsonName(), GoName: f.name, Optional: f.json.optional || f.viaPointer, Doc: f.doc}
}

// neverField returns the schema field for f in an input or rule if f is
// undecodable. Go would reject any value, so TypeScript should too.
func (f selectedField[T]) neverField() Field {
	out := f.field()
	out.Optional, out.Type = true, &Type{Kind: TypeNever}
	return out
}

// selectFields returns the fields encoding/json encodes for the struct
// root, in encoding order. It follows typeFields in encoding/json: walk
// embedded structs breadth first, each type once, then keep the dominant
// field of each name. fieldsOf lists a struct's own fields.
func selectFields[T any](root T, fieldsOf func(T) []structField[T], same func(a, b T) bool) []selectedField[T] {
	type embed struct {
		typ         T
		index       []int
		viaPointer  bool
		undecodable bool
		// repeated is set if the same level embeds typ more than once, so
		// its fields conflict with themselves.
		repeated bool
	}
	var found []selectedField[T]
	var visited []T
	for level := []embed{{typ: root}}; len(level) > 0; {
		var next []embed
		for _, e := range level {
			if slices.ContainsFunc(visited, func(t T) bool { return same(t, e.typ) }) {
				continue
			}
			visited = append(visited, e.typ)
			for i, sf := range fieldsOf(e.typ) {
				tag := parseJSONTag(sf.tag.Get("json"))
				if tag.skip {
					continue
				}
				index := append(slices.Clip(e.index), i)
				undecodable := e.undecodable || sf.embedded && sf.pointer && !sf.exported
				if sf.embedded && sf.isStruct && tag.name == "" {
					if j := slices.IndexFunc(next, func(n embed) bool { return same(n.typ, sf.base) }); j >= 0 {
						next[j].repeated = true
					} else {
						next = append(next, embed{typ: sf.base, index: index, viaPointer: e.viaPointer || sf.pointer, undecodable: undecodable})
					}
					continue
				}
				// An embedded struct with a tag name is encoded even if its
				// type is unexported.
				if !sf.exported && (!sf.embedded || !sf.isStruct) {
					continue
				}
				f := selectedField[T]{structField: sf, json: tag, index: index, viaPointer: e.viaPointer, undecodable: undecodable}
				found = append(found, f)
				if e.repeated {
					found = append(found, f)
				}
			}
		}
		level = next
	}

	// Within a name, the shallowest field wins, then a tagged one. A tie
	// drops the name.
	rank := func(a, b selectedField[T]) int {
		return cmp.Or(cmp.Compare(len(a.index), len(b.index)), -cmp.Compare(btoi(a.json.name != ""), btoi(b.json.name != "")))
	}
	slices.SortStableFunc(found, func(a, b selectedField[T]) int {
		return cmp.Or(strings.Compare(a.jsonName(), b.jsonName()), rank(a, b))
	})
	var out []selectedField[T]
	for i := 0; i < len(found); {
		end := i + 1
		for end < len(found) && found[end].jsonName() == found[i].jsonName() {
			end++
		}
		if end == i+1 || rank(found[i], found[i+1]) != 0 {
			out = append(out, found[i])
		}
		i = end
	}
	slices.SortFunc(out, func(a, b selectedField[T]) int { return slices.Compare(a.index, b.index) })
	return out
}

// setQuoted applies the string tag option of sf to f, whose Type is set.
// scalar reports whether sf.base is a boolean, number or string. Encoding a
// scalar with its own MarshalJSON ignores the option, but decoding one with
// its own UnmarshalJSON unquotes the value first.
func setQuoted[T any](f *Field, sf selectedField[T], scalar, input bool) {
	if !sf.json.quoted || !scalar {
		return
	}
	custom := f.Type.Kind == TypeUnknown || f.Type.Kind == TypePointer && f.Type.Elem.Kind == TypeUnknown
	if custom && !input {
		return
	}
	f.Quoted = true
	if sf.pointer && f.Type.Kind == TypeUnknown {
		f.Type = &Type{Kind: TypePointer, Elem: f.Type}
	}
}

func btoi(b bool) int {
	if b {
		return 1
	}
	return 0
}
