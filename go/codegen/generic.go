package codegen

import (
	"cmp"
	"fmt"
	"go/token"
	"go/types"
	"net/url"
	"path"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

// Both generators write the name of a generic instance like reflect does,
// Page[example.com/api.User], so that EmitSchema can tell instances apart by
// their type arguments. reflectName and goName must return the same string
// for the same type.

// reflectName returns t.Name() without the parts go/types can't reproduce:
// the compiler escapes dots in package paths and numbers types declared in
// functions.
func reflectName(t reflect.Type) string {
	name := t.Name()
	i := strings.IndexByte(name, '[')
	if i < 0 {
		return name
	}
	// A bracket in a struct tag makes reflect leave the package name in.
	base := name[strings.LastIndexByte(name[:i], '.')+1 : i]
	var b strings.Builder
	b.WriteString(base)
	for s := name[i:]; s != ""; {
		if q, err := strconv.QuotedPrefix(s); err == nil {
			b.WriteString(q)
			s = s[len(q):]
			continue
		}
		if s[0] == '%' && len(s) >= 3 {
			if c, err := url.PathUnescape(s[:3]); err == nil {
				b.WriteString(c)
				s = s[3:]
				continue
			}
		}
		if rest, ok := strings.CutPrefix(s, "·"); ok {
			s = strings.TrimLeft(rest, "0123456789")
			continue
		}
		_, n := utf8.DecodeRuneInString(s)
		b.WriteString(s[:n])
		s = s[n:]
	}
	return b.String()
}

// goName is reflectName for a go/types type.
func goName(t *types.Named) string {
	var b strings.Builder
	b.WriteString(t.Obj().Name())
	writeTypeArgs(&b, t)
	return b.String()
}

func writeTypeArgs(b *strings.Builder, t *types.Named) {
	args := t.TypeArgs()
	if args.Len() == 0 {
		return
	}
	b.WriteString("[")
	for i := range args.Len() {
		if i > 0 {
			b.WriteString(",")
		}
		writeGoType(b, args.At(i))
	}
	b.WriteString("]")
}

// writeGoType writes t like the compiler does in the name of an instance.
func writeGoType(b *strings.Builder, t types.Type) {
	switch t := types.Unalias(t).(type) {
	case *types.Named:
		b.WriteString(qualifier(t.Obj()) + t.Obj().Name())
		writeTypeArgs(b, t)
	case *types.Basic:
		b.WriteString(types.Typ[t.Kind()].String()) // uint8, not byte
	case *types.Pointer:
		b.WriteString("*")
		writeGoType(b, t.Elem())
	case *types.Slice:
		b.WriteString("[]")
		writeGoType(b, t.Elem())
	case *types.Array:
		fmt.Fprintf(b, "[%d]", t.Len())
		writeGoType(b, t.Elem())
	case *types.Map:
		b.WriteString("map[")
		writeGoType(b, t.Key())
		b.WriteString("]")
		writeGoType(b, t.Elem())
	case *types.Chan:
		writeChan(b, t)
	case *types.Struct:
		writeStruct(b, t)
	case *types.Interface:
		writeInterface(b, t)
	case *types.Signature:
		b.WriteString("func")
		writeSignature(b, t)
	default:
		b.WriteString(t.String())
	}
}

func writeChan(b *strings.Builder, t *types.Chan) {
	switch t.Dir() {
	case types.RecvOnly:
		b.WriteString("<-chan ")
	case types.SendOnly:
		b.WriteString("chan<- ")
	default:
		b.WriteString("chan ")
		if elem, ok := types.Unalias(t.Elem()).(*types.Chan); ok && elem.Dir() == types.RecvOnly {
			b.WriteString("(")
			writeChan(b, elem)
			b.WriteString(")")
			return
		}
	}
	writeGoType(b, t.Elem())
}

func writeStruct(b *strings.Builder, t *types.Struct) {
	b.WriteString("struct {")
	for i := range t.NumFields() {
		if i > 0 {
			b.WriteString(";")
		}
		b.WriteString(" ")
		f := t.Field(i)
		if !f.Embedded() {
			b.WriteString(memberName(f) + " ")
		}
		writeGoType(b, f.Type())
		if tag := t.Tag(i); tag != "" {
			b.WriteString(" " + strconv.Quote(tag))
		}
	}
	if t.NumFields() > 0 {
		b.WriteString(" ")
	}
	b.WriteString("}")
}

func writeInterface(b *strings.Builder, t *types.Interface) {
	methods := slices.SortedFunc(t.Methods(), func(x, y *types.Func) int {
		return cmp.Or(-cmp.Compare(btoi(x.Exported()), btoi(y.Exported())),
			cmp.Compare(x.Name(), y.Name()), cmp.Compare(qualifier(x), qualifier(y)))
	})
	b.WriteString("interface {")
	for i, m := range methods {
		if i > 0 {
			b.WriteString(";")
		}
		b.WriteString(" " + memberName(m))
		writeSignature(b, m.Signature())
	}
	if len(methods) > 0 {
		b.WriteString(" ")
	}
	b.WriteString("}")
}

func writeSignature(b *strings.Builder, sig *types.Signature) {
	tuple := func(t *types.Tuple, variadic bool) {
		b.WriteString("(")
		for i := range t.Len() {
			if i > 0 {
				b.WriteString(", ")
			}
			typ := t.At(i).Type()
			if s, ok := typ.(*types.Slice); ok && variadic && i == t.Len()-1 {
				b.WriteString("...")
				typ = s.Elem()
			}
			writeGoType(b, typ)
		}
		b.WriteString(")")
	}
	tuple(sig.Params(), sig.Variadic())
	switch res := sig.Results(); res.Len() {
	case 0:
	case 1:
		b.WriteString(" ")
		writeGoType(b, res.At(0).Type())
	default:
		b.WriteString(" ")
		tuple(res, false)
	}
}

// memberName returns the name of a field or method, with its package if it
// is unexported.
func memberName(obj types.Object) string {
	if token.IsExported(obj.Name()) {
		return obj.Name()
	}
	return qualifier(obj) + obj.Name()
}

// qualifier returns obj's package path and a dot, or "" for a predeclared
// type. A running program knows its main package only as main.
func qualifier(obj types.Object) string {
	switch pkg := obj.Pkg(); {
	case pkg == nil:
		return ""
	case pkg.Name() == "main":
		return "main."
	default:
		return pkg.Path() + "."
	}
}

// tsName is the TypeScript name a type asks for. Another type may have it.
type tsName struct {
	name string
	// args are the type arguments of a generic instance, in Go syntax.
	args string
	// qualified is set if name starts with the type arguments.
	qualified bool
}

func (n tsName) compare(o tsName) int {
	return cmp.Or(cmp.Compare(btoi(n.qualified), btoi(o.qualified)), cmp.Compare(n.name, o.name))
}

// tsNames returns the name each of the named types asks for: its Go name, or
// for one of several instances of a generic type, its type arguments and its
// Go name, as in UserPage for Page[User]. Arguments with the same name from
// different packages keep their package name, as in BillingUserPage. The
// fields of the arguments don't matter.
func tsNames(named []*Type) map[*Type]tsName {
	type generic struct{ name, pkgPath string }
	instances := map[generic][]string{}
	keyOf := func(t *Type) (generic, string) {
		_, args, _ := strings.Cut(t.Name, "[")
		return generic{exportedBase(t), t.PkgPath}, strings.TrimSuffix(args, "]")
	}
	for _, t := range named {
		if g, args := keyOf(t); args != "" && !slices.Contains(instances[g], args) {
			instances[g] = append(instances[g], args)
		}
	}
	out := make(map[*Type]tsName, len(named))
	for _, t := range named {
		g, args := keyOf(t)
		n := tsName{name: g.name, args: args}
		if args != "" && len(instances[g]) > 1 {
			prefix, _ := argsIdent(args, false)
			if slices.ContainsFunc(instances[g], func(other string) bool {
				p, _ := argsIdent(other, false)
				return other != args && p == prefix
			}) {
				prefix, _ = argsIdent(args, true)
			}
			n.name, n.qualified = prefix+g.name, true
		}
		out[t] = n
	}
	return out
}

// argsIdent turns the type arguments that s starts with into an identifier
// and returns what follows them. If withPkg is set, the names of defined
// types start with their package name.
func argsIdent(s string, withPkg bool) (ident, rest string) {
	for {
		var arg string
		arg, s = argIdent(s, withPkg)
		ident += arg
		var more bool
		if s, more = strings.CutPrefix(s, ","); !more {
			return ident, s
		}
	}
}

// argIdent is argsIdent for one type.
func argIdent(s string, withPkg bool) (ident, rest string) {
	if elem, ok := strings.CutPrefix(s, "*"); ok {
		ident, rest = argIdent(elem, withPkg)
		return ident + "Ptr", rest
	}
	if key, ok := strings.CutPrefix(s, "map["); ok {
		k, rest := argIdent(key, withPkg)
		v, rest := argIdent(strings.TrimPrefix(rest, "]"), withPkg)
		return k + v + "Map", rest
	}
	if array, ok := strings.CutPrefix(s, "["); ok {
		n, elem, _ := strings.Cut(array, "]")
		ident, rest = argIdent(elem, withPkg)
		if n == "" {
			return ident + "Slice", rest
		}
		return ident + "Array" + n, rest
	}
	for _, lit := range []struct{ prefix, ident string }{
		{"interface {}", "Any"},
		{"interface {", "Interface"},
		{"struct {", "Struct"},
		{"func(", "Func"},
		{"chan ", "Chan"},
		{"chan<- ", "Chan"},
		{"<-chan ", "Chan"},
	} {
		if strings.HasPrefix(s, lit.prefix) {
			return lit.ident, s[argLen(s):]
		}
	}
	end := strings.IndexAny(s, "[],")
	if end < 0 {
		end = len(s)
	}
	name, rest := s[:end], s[end:]
	if i := strings.LastIndexByte(name, '.'); i >= 0 {
		if withPkg {
			ident = pkgIdent(name[:i])
		}
		name = name[i+1:]
	}
	if args, ok := strings.CutPrefix(rest, "["); ok {
		var inner string
		inner, rest = argsIdent(args, withPkg)
		ident += inner
		rest = strings.TrimPrefix(rest, "]")
	}
	return ident + upperIdent(name), rest
}

// argLen returns the length of the type argument that s starts with.
func argLen(s string) int {
	depth := 0
	for i := 0; i < len(s); i++ {
		switch s[i] {
		case '"':
			if q, err := strconv.QuotedPrefix(s[i:]); err == nil {
				i += len(q) - 1
			}
		case '(', '[', '{':
			depth++
		case ')', ']', '}', ',':
			if depth == 0 {
				return i
			}
			if s[i] != ',' {
				depth--
			}
		}
	}
	return len(s)
}

// pkgIdent turns the last element of a package path into a capitalized
// identifier: example.com/fleet-models becomes Fleetmodels.
func pkgIdent(pkgPath string) string {
	return upperIdent(path.Base(pkgPath))
}

// upperIdent capitalizes s and drops what isn't an ASCII letter or digit. It
// returns "" if no identifier can start with the result.
func upperIdent(s string) string {
	var b strings.Builder
	for _, r := range s {
		if r < unicode.MaxASCII && (unicode.IsLetter(r) || unicode.IsDigit(r)) {
			b.WriteRune(r)
		}
	}
	s = b.String()
	if s == "" || !unicode.IsLetter(rune(s[0])) {
		return ""
	}
	return strings.ToUpper(s[:1]) + s[1:]
}
