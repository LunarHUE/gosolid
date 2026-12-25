package codegen

import (
	"bytes"
	"cmp"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"path"
	"slices"
	"strconv"
	"strings"
	"unicode"
)

// The top-level interfaces the module augmentation extends. Go types
// can't take these names.
const (
	capabilitiesIdent = "GosolidCapabilities"
	middlewareIdent   = "GosolidMiddleware"
)

// EmitSchema renders s as capabilities.gen.d.ts. The output is stable: the
// same schema always produces the same bytes.
//
// Every exported Go struct with fields becomes an exported interface with
// its Go doc comment, named after the Go type. An exported map, slice or
// array type that contains itself becomes an exported type alias. When two
// such types share a name, the later one in (name, package path) order takes
// its package name as a prefix, then a number. So does the second shape of
// one Go type, such as a struct whose JSON depends on whether encoding/json
// can take its address. GosolidCapabilities and GosolidMiddleware
// list the endpoints, and a module augmentation makes ServerCapabilities
// and ServerMiddleware in @lunarhue/gosolid extend them. The augmentation
// refers only to those two names, so a Go type whose name matches
// something @lunarhue/gosolid exports can't shadow it.
//
// A middleware's entry types its rule and its client context, the C in
// Middleware[R, S, C]; its server value S stays out. A middleware whose C
// is gosolid.NoClient gets only a rule. One whose context has nonnull
// fields becomes a union with one member per value of the rule field it
// narrows on, so InferContext can pick the member whose rule matches a
// route's meta.
//
// The file carries no lint directives: it lives in .gosolid/, which
// linters skip.
func EmitSchema(s Schema) []byte {
	e := newEmitter(s)
	var b bytes.Buffer
	b.WriteString(Header)
	for _, d := range e.defs {
		b.WriteString("\n")
		writeDoc(&b, "", d.t.Doc)
		if d.t.Kind == TypeObject {
			fmt.Fprintf(&b, "export interface %s %s\n", d.ident, e.object(d.t.Fields, 0))
		} else {
			fmt.Fprintf(&b, "export type %s = %s;\n", d.ident, e.shape(d.t, 0))
		}
	}

	b.WriteString("\n")
	b.WriteString("export interface " + capabilitiesIdent + " {\n")
	for _, c := range s.Capabilities {
		fmt.Fprintf(&b, "  %s: {\n    kind: %s;\n    input: %s;\n    output: %s;\n  };\n",
			jsString(c.Name), jsString(string(c.Kind)), e.typ(c.Input, 4), e.typ(c.Output, 4))
	}
	b.WriteString("}\n\n")
	b.WriteString("export interface " + middlewareIdent + " {\n")
	for _, m := range s.Middlewares {
		fmt.Fprintf(&b, "  %s:%s;\n", jsString(m.Name), e.middleware(m))
	}
	b.WriteString("}\n\n")

	b.WriteString(`declare module "@lunarhue/gosolid" {` + "\n")
	b.WriteString("  interface ServerCapabilities extends " + capabilitiesIdent + " {}\n")
	b.WriteString("  interface ServerMiddleware extends " + middlewareIdent + " {}\n")
	b.WriteString("}\n")
	return b.Bytes()
}

// emitter holds the names of a schema's interfaces and type aliases.
type emitter struct {
	// names maps each occurrence of a named type to its name.
	names map[*Type]string
	// refs maps a recursive reference to the name of the type it stands for.
	refs map[*Type]string
	// inAlias holds the maps between a type alias and its reference to
	// itself. TypeScript rejects type Dir = Record<string, Dir>, so they
	// are written as index signatures.
	inAlias map[*Type]bool
	defs    []def
	fps     map[*Type]string
}

// def is one exported interface or type alias.
type def struct {
	ident string
	t     *Type
}

// defKey identifies one def. Instances of a generic Go type share a
// name and package, so the fingerprint of the shape tells them apart.
type defKey struct {
	name, pkgPath, fp string
}

func newEmitter(s Schema) *emitter {
	e := &emitter{names: map[*Type]string{}, refs: map[*Type]string{}, inAlias: map[*Type]bool{}, fps: map[*Type]string{}}
	occurrences := map[defKey][]*Type{}
	refsTo := map[defKey][]*Type{}
	type frame struct {
		t   *Type
		key defKey
		ok  bool
	}
	var stack []frame
	var walk func(t *Type)
	walk = func(t *Type) {
		if t == nil {
			return
		}
		switch t.Kind {
		case TypeRef:
			for i := len(stack) - 1; i >= 0; i-- {
				f := stack[i]
				if f.t.Name != t.Name || f.t.PkgPath != t.PkgPath || f.t.variant != t.variant || (f.t.Kind != TypeObject && t.Name == "") {
					continue
				}
				if f.t.Kind != TypeObject {
					base := exportedBase(f.t)
					if base == "" {
						break
					}
					// Only a type that something refers to needs an alias.
					f.key, f.ok = defKey{name: base, pkgPath: t.PkgPath, fp: e.fingerprint(f.t)}, true
					occurrences[f.key] = append(occurrences[f.key], f.t)
					for _, in := range stack[i:] {
						e.inAlias[in.t] = in.t.Kind == TypeMap
					}
				}
				if f.ok {
					refsTo[f.key] = append(refsTo[f.key], t)
				}
				break
			}
			return
		case TypeObject:
			f := frame{t: t}
			if base := interfaceBase(t); base != "" {
				f.key, f.ok = defKey{name: base, pkgPath: t.PkgPath, fp: e.fingerprint(t)}, true
				occurrences[f.key] = append(occurrences[f.key], t)
			}
			stack = append(stack, f)
			for _, field := range t.Fields {
				walk(field.Type)
			}
			stack = stack[:len(stack)-1]
			return
		}
		if t.Elem != nil {
			stack = append(stack, frame{t: t})
			walk(t.Elem)
			stack = stack[:len(stack)-1]
		}
	}
	for _, c := range s.Capabilities {
		walk(c.Input)
		walk(c.Output)
	}
	for _, m := range s.Middlewares {
		walk(m.Rule)
		walk(m.Context)
	}

	keys := make([]defKey, 0, len(occurrences))
	lowest := map[defKey]variant{}
	for k, ts := range occurrences {
		keys = append(keys, k)
		lowest[k] = slices.MinFunc(ts, func(a, b *Type) int { return cmp.Compare(a.variant, b.variant) }).variant
	}
	slices.SortFunc(keys, func(a, b defKey) int {
		return cmp.Or(cmp.Compare(a.name, b.name), cmp.Compare(a.pkgPath, b.pkgPath), cmp.Compare(lowest[a], lowest[b]), cmp.Compare(a.fp, b.fp))
	})
	taken := map[string]bool{"Record": true, capabilitiesIdent: true, middlewareIdent: true}
	for _, k := range keys {
		ident := pickIdent(k, taken)
		taken[ident] = true
		for _, t := range occurrences[k] {
			e.names[t] = ident
		}
		for _, t := range refsTo[k] {
			e.refs[t] = ident
		}
		e.defs = append(e.defs, def{ident: ident, t: occurrences[k][0]})
	}
	slices.SortFunc(e.defs, func(a, b def) int { return cmp.Compare(a.ident, b.ident) })
	return e
}

// interfaceBase returns the interface name for an exported Go struct with
// fields, or "" if t is emitted inline.
func interfaceBase(t *Type) string {
	if t.Kind != TypeObject || len(t.Fields) == 0 {
		return ""
	}
	return exportedBase(t)
}

// exportedBase returns the name of an exported Go type without its type
// arguments, or "" if t is unexported or unnamed.
func exportedBase(t *Type) string {
	// reflect names generic instances Page[pkg.T].
	name, _, _ := strings.Cut(t.Name, "[")
	if !isIdent(name) || name[0] < 'A' || name[0] > 'Z' {
		return ""
	}
	return name
}

func pickIdent(k defKey, taken map[string]bool) string {
	cands := []string{k.name}
	if p := pkgIdent(k.pkgPath); p != "" {
		cands = append(cands, p+k.name)
	}
	for _, c := range cands {
		if !taken[c] {
			return c
		}
	}
	for n := 2; ; n++ {
		if c := k.name + strconv.Itoa(n); !taken[c] {
			return c
		}
	}
}

// pkgIdent turns the last element of a package path into a capitalized
// identifier: example.com/fleet-models becomes Fleetmodels.
func pkgIdent(pkgPath string) string {
	var b strings.Builder
	for _, r := range path.Base(pkgPath) {
		if r < unicode.MaxASCII && (unicode.IsLetter(r) || unicode.IsDigit(r)) {
			b.WriteRune(r)
		}
	}
	s := b.String()
	if s == "" || !unicode.IsLetter(rune(s[0])) {
		return ""
	}
	return strings.ToUpper(s[:1]) + s[1:]
}

// fingerprint hashes the JSON shape of t, so equal shapes get equal
// fingerprints wherever they occur.
func (e *emitter) fingerprint(t *Type) string {
	if t == nil {
		return "nil"
	}
	if fp, ok := e.fps[t]; ok {
		return fp
	}
	var b strings.Builder
	fmt.Fprintf(&b, "%d %q %q %s;", t.Kind, t.PkgPath, t.Name, e.fingerprint(t.Elem))
	for _, f := range t.Fields {
		fmt.Fprintf(&b, "%q %t %t %q", f.Name, f.Optional, f.Quoted, f.Enum)
		if n := f.NonNullWhen; n != nil {
			fmt.Fprintf(&b, " %q %q", n.RuleField, n.Values)
		}
		fmt.Fprintf(&b, " %s;", e.fingerprint(f.Type))
	}
	sum := sha256.Sum256([]byte(b.String()))
	fp := hex.EncodeToString(sum[:16])
	e.fps[t] = fp
	return fp
}

// typ renders t as a TypeScript type. indent is the number of spaces
// before the line the type starts on; object members go two deeper.
func (e *emitter) typ(t *Type, indent int) string {
	if name, ok := e.names[t]; ok {
		return name
	}
	return e.shape(t, indent)
}

// shape renders t like typ, but spells it out even if t itself has a name.
func (e *emitter) shape(t *Type, indent int) string {
	if t == nil {
		return "unknown"
	}
	switch t.Kind {
	case TypeBoolean:
		return "boolean"
	case TypeNumber:
		return "number"
	case TypeString:
		return "string"
	case TypePointer:
		return e.typ(t.Elem, indent) + " | null"
	case TypeSlice:
		return e.array(t.Elem, indent) + " | null"
	case TypeArray:
		return e.array(t.Elem, indent)
	case TypeMap:
		if e.inAlias[t] {
			return "{ [key: string]: " + e.typ(t.Elem, indent) + " } | null"
		}
		return "Record<string, " + e.typ(t.Elem, indent) + "> | null"
	case TypeObject:
		return e.object(t.Fields, indent)
	case TypeRef:
		if name, ok := e.refs[t]; ok {
			return name
		}
		return "unknown"
	default:
		return "unknown"
	}
}

// nonNull renders t without null, for a context field the rule guarantees.
func (e *emitter) nonNull(t *Type, indent int) string {
	if t == nil {
		return "unknown"
	}
	switch t.Kind {
	case TypePointer:
		return e.nonNull(t.Elem, indent)
	case TypeSlice:
		return e.array(t.Elem, indent)
	case TypeMap:
		return "Record<string, " + e.typ(t.Elem, indent) + ">"
	default:
		return e.typ(t, indent)
	}
}

func (e *emitter) array(elem *Type, indent int) string {
	inner := e.typ(elem, indent)
	_, named := e.names[elem]
	if elem != nil && !named && (elem.Kind == TypePointer || elem.Kind == TypeSlice || elem.Kind == TypeMap) {
		inner = "(" + inner + ")" // T | null
	}
	return inner + "[]"
}

func (e *emitter) object(fields []Field, indent int) string {
	if len(fields) == 0 {
		return "Record<string, never>"
	}
	pad := strings.Repeat(" ", indent+2)
	var b bytes.Buffer
	b.WriteString("{\n")
	for _, f := range fields {
		writeDoc(&b, pad, f.Doc)
		opt := ""
		if f.Optional {
			opt = "?"
		}
		fmt.Fprintf(&b, "%s%s%s: %s;\n", pad, propName(f.Name), opt, e.field(f, indent+2))
	}
	b.WriteString(strings.Repeat(" ", indent) + "}")
	return b.String()
}

func (e *emitter) field(f Field, indent int) string {
	switch {
	case f.Quoted && f.Type.Kind == TypePointer:
		return "string | null"
	case f.Quoted:
		return "string"
	case len(f.Enum) > 0:
		return literals(f.Enum)
	default:
		return e.typ(f.Type, indent)
	}
}

// middleware renders the value of one ServerMiddleware entry, starting
// with the space or newline after the colon.
func (e *emitter) middleware(m MiddlewareSchema) string {
	if m.Context == nil {
		return fmt.Sprintf(" {\n    rule: %s;\n  }", e.typ(m.Rule, 4))
	}
	rf, narrowed := narrowing(m)
	if len(narrowed) == 0 {
		return fmt.Sprintf(" {\n    rule: %s;\n    context: %s;\n  }", e.typ(m.Rule, 4), e.typ(m.Context, 4))
	}
	rule, ctx := e.typ(m.Rule, 8), e.typ(m.Context, 8)
	var b strings.Builder
	for _, v := range rf.Enum {
		var guaranteed []string
		for _, f := range narrowed {
			if slices.Contains(f.NonNullWhen.Values, v) {
				typ := "string"
				if !f.Quoted {
					typ = e.nonNull(f.Type, 8)
				}
				guaranteed = append(guaranteed, propName(f.Name)+": "+typ)
			}
		}
		c := ctx
		if len(guaranteed) > 0 {
			c += " & { " + strings.Join(guaranteed, "; ") + " }"
		}
		fmt.Fprintf(&b, "\n    | {\n        rule: %s & { %s: %s };\n        context: %s;\n      }", rule, propName(rf.Name), jsString(v), c)
	}
	return b.String()
}

// writeDoc writes doc as a JSDoc comment, each line starting with pad.
func writeDoc(b *bytes.Buffer, pad, doc string) {
	if doc == "" {
		return
	}
	doc = strings.ReplaceAll(doc, "*/", `*\/`)
	lines := strings.Split(doc, "\n")
	if len(lines) == 1 {
		fmt.Fprintf(b, "%s/** %s */\n", pad, doc)
		return
	}
	b.WriteString(pad + "/**\n")
	for _, l := range lines {
		if l = strings.TrimRight(l, " \t"); l == "" {
			b.WriteString(pad + " *\n")
		} else {
			b.WriteString(pad + " * " + l + "\n")
		}
	}
	b.WriteString(pad + " */\n")
}

func literals(vals []string) string {
	parts := make([]string, len(vals))
	for i, v := range vals {
		parts[i] = jsString(v)
	}
	return strings.Join(parts, " | ")
}

// jsString quotes s as a JavaScript string literal.
func jsString(s string) string {
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(s); err != nil {
		panic(err) // a string always encodes
	}
	return strings.TrimSuffix(b.String(), "\n")
}

// propName quotes a property name unless it is a plain identifier.
func propName(s string) string {
	if isIdent(s) {
		return s
	}
	return jsString(s)
}

func isIdent(s string) bool {
	if s == "" {
		return false
	}
	for i, r := range s {
		ok := r == '_' || r == '$' || (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (i > 0 && r >= '0' && r <= '9')
		if !ok {
			return false
		}
	}
	return true
}
