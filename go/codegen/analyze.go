package codegen

import (
	"errors"
	"fmt"
	"go/ast"
	"go/constant"
	"go/token"
	"go/types"
	"reflect"
	"regexp"
	"slices"
	"strings"

	"github.com/lunarhue/gosolid/go/gosolid"
)

const gosolidPath = "github.com/lunarhue/gosolid/go/gosolid"

// nameRE is gosolid's rule for capability and middleware names.
var nameRE = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_-]*(\.[A-Za-z][A-Za-z0-9_-]*)*$`)

// AnalyzeFiles builds a [Schema] from a type-checked package. It finds
// every call to (*gosolid.App).Handle and (*gosolid.App).Use in files and
// reads the endpoint's input and output types from its static type, so
// the second argument must have type *gosolid.Loader, *gosolid.Capability
// or *gosolid.Middleware, not the Endpoint or Interceptor interface. Names
// must be constant strings.
//
// info must have Types, Uses and Selections filled in. Doc comments come
// from files, so types declared in other packages have none; [AnalyzeDir]
// reads those packages' source too.
func AnalyzeFiles(fset *token.FileSet, files []*ast.File, info *types.Info) (Schema, error) {
	return analyze(fset, files, info, nil)
}

// sourceFunc returns the parsed files of the package with the given
// import path, or nil if its source isn't available.
type sourceFunc func(pkgPath string) []*ast.File

func analyze(fset *token.FileSet, files []*ast.File, info *types.Info, source sourceFunc) (Schema, error) {
	a := &analyzer{
		fset:   fset,
		info:   info,
		docs:   newDocIndex(source),
		capsAt: map[string]token.Position{},
		mwsAt:  map[string]token.Position{},
	}
	a.docs.add("", files...)
	for _, f := range files {
		ast.Inspect(f, func(n ast.Node) bool {
			if call, ok := n.(*ast.CallExpr); ok {
				a.call(call)
			}
			return true
		})
	}
	if len(a.errs) > 0 {
		return Schema{}, errors.Join(a.errs...)
	}
	slices.SortFunc(a.schema.Capabilities, func(x, y CapabilitySchema) int { return strings.Compare(x.Name, y.Name) })
	slices.SortFunc(a.schema.Middlewares, func(x, y MiddlewareSchema) int { return strings.Compare(x.Name, y.Name) })
	if err := validate(a.schema); err != nil {
		return Schema{}, err
	}
	return a.schema, nil
}

type analyzer struct {
	fset   *token.FileSet
	info   *types.Info
	docs   *docIndex
	schema Schema
	errs   []error
	capsAt map[string]token.Position
	mwsAt  map[string]token.Position
}

func (a *analyzer) errorf(pos token.Pos, format string, args ...any) {
	a.errs = append(a.errs, fmt.Errorf("%s: %s", a.fset.Position(pos), fmt.Sprintf(format, args...)))
}

// call records call if it registers an endpoint or middleware.
func (a *analyzer) call(call *ast.CallExpr) {
	sel, ok := ast.Unparen(call.Fun).(*ast.SelectorExpr)
	if !ok {
		return
	}
	fn, ok := a.info.Uses[sel.Sel].(*types.Func)
	if !ok || !isAppMethod(fn) {
		return
	}
	args := call.Args
	// (*gosolid.App).Handle(app, name, e) passes the receiver first.
	if s := a.info.Selections[sel]; s != nil && s.Kind() == types.MethodExpr {
		args = args[1:]
	}
	if len(args) != 2 {
		return
	}
	what := "capability"
	if fn.Name() == "Use" {
		what = "middleware"
	}
	name, ok := a.name(what, args[0])
	if !ok {
		return
	}
	pos := a.fset.Position(call.Pos())
	seen := a.capsAt
	if what == "middleware" {
		seen = a.mwsAt
	}
	if prev, dup := seen[name]; dup {
		a.errorf(args[0].Pos(), "%s %q is already registered at %s", what, name, prev)
		return
	}
	seen[name] = pos

	tv := a.info.Types[args[1]]
	named := gosolidInstance(tv.Type)
	want := []string{"Loader", "Capability"}
	if what == "middleware" {
		want = []string{"Middleware"}
	}
	if named == nil || !slices.Contains(want, named.Obj().Name()) {
		a.errorf(args[1].Pos(), "%s %q: the argument has static type %s, which hides its Go types; pass %s directly or through a variable or field of that type",
			what, name, a.typeString(tv.Type), wantDesc(want))
		return
	}
	targs := named.TypeArgs()
	w := &typeWalker{docs: a.docs}
	// arg converts the i'th type argument, reporting failures against
	// the endpoint argument.
	ok = true
	arg := func(i int, role string) *Type {
		t, err := w.typ(targs.At(i))
		if err != nil {
			a.errorf(args[1].Pos(), "%s %q %s: %v", what, name, role, err)
			ok = false
		}
		return t
	}
	switch named.Obj().Name() {
	case "Loader":
		in, out := arg(0, "input"), arg(1, "output")
		if ok {
			a.schema.Capabilities = append(a.schema.Capabilities, CapabilitySchema{Name: name, Kind: gosolid.KindLoader, Input: in, Output: out, Pos: pos})
		}
	case "Capability":
		in := arg(0, "input")
		out := &Type{Kind: TypeUnknown, Name: "RawMessage", PkgPath: "encoding/json"}
		if ok {
			a.schema.Capabilities = append(a.schema.Capabilities, CapabilitySchema{Name: name, Kind: gosolid.KindCapability, Input: in, Output: out, Pos: pos})
		}
	case "Middleware":
		// The server value (type argument 1) never reaches the client, so
		// it gets no TypeScript type and may be anything. A NoClient
		// middleware gets no context type either.
		rule := arg(0, "rule")
		var ctx *Type
		if !isNoClient(targs.At(2)) {
			ctx = arg(2, "client context")
		}
		if ok {
			a.schema.Middlewares = append(a.schema.Middlewares, MiddlewareSchema{Name: name, Rule: rule, Context: ctx, Pos: pos})
		}
	}
}

// name returns the constant string value of arg.
func (a *analyzer) name(what string, arg ast.Expr) (string, bool) {
	tv := a.info.Types[arg]
	if tv.Value == nil || tv.Value.Kind() != constant.String {
		a.errorf(arg.Pos(), "%s name must be a constant string, so gosolid gen can read it without running the program", what)
		return "", false
	}
	name := constant.StringVal(tv.Value)
	if !nameRE.MatchString(name) {
		a.errorf(arg.Pos(), "invalid %s name %q", what, name)
		return "", false
	}
	return name, true
}

func (a *analyzer) typeString(t types.Type) string {
	if t == nil {
		return "unknown"
	}
	return types.TypeString(t, func(p *types.Package) string { return p.Name() })
}

func wantDesc(want []string) string {
	parts := make([]string, len(want))
	for i, w := range want {
		parts[i] = "*gosolid." + w
	}
	return strings.Join(parts, " or ")
}

// isAppMethod reports whether fn is (*gosolid.App).Handle or Use.
func isAppMethod(fn *types.Func) bool {
	if fn.Name() != "Handle" && fn.Name() != "Use" {
		return false
	}
	sig, ok := fn.Type().(*types.Signature)
	if !ok || sig.Recv() == nil {
		return false
	}
	recv := sig.Recv().Type()
	if p, ok := recv.(*types.Pointer); ok {
		recv = p.Elem()
	}
	named, ok := types.Unalias(recv).(*types.Named)
	return ok && isGosolid(named.Obj(), "App")
}

// gosolidInstance returns the named type behind *gosolid.Loader[...],
// *gosolid.Capability[...] or *gosolid.Middleware[...], or nil.
func gosolidInstance(t types.Type) *types.Named {
	if t == nil {
		return nil
	}
	p, ok := types.Unalias(t).(*types.Pointer)
	if !ok {
		return nil
	}
	named, ok := types.Unalias(p.Elem()).(*types.Named)
	if !ok || named.Obj().Pkg() == nil || named.Obj().Pkg().Path() != gosolidPath {
		return nil
	}
	switch named.Obj().Name() {
	case "Loader":
		if named.TypeArgs().Len() == 2 {
			return named
		}
	case "Middleware":
		if named.TypeArgs().Len() == 3 {
			return named
		}
	case "Capability":
		if named.TypeArgs().Len() == 1 {
			return named
		}
	}
	return nil
}

// isNoClient reports whether t is gosolid.NoClient, an alias of struct{}.
func isNoClient(t types.Type) bool {
	return types.Identical(t, types.NewStruct(nil, nil))
}

func isGosolid(obj types.Object, name string) bool {
	return obj.Pkg() != nil && obj.Pkg().Path() == gosolidPath && obj.Name() == name
}

// typeWalker reduces go/types types to [Type], mirroring the reflection
// rules in codegen.go.
type typeWalker struct {
	docs *docIndex
	// seen holds the structs, pointers, slices, arrays and maps on the
	// current path, to stop recursion.
	seen []types.Type
}

func (w *typeWalker) typ(t types.Type) (*Type, error) {
	t = types.Unalias(t)
	out := &Type{}
	if named, ok := t.(*types.Named); ok {
		obj := named.Obj()
		out.Name = obj.Name()
		if obj.Pkg() != nil {
			out.PkgPath = obj.Pkg().Path()
		}
		out.Doc = w.docs.typeDoc(obj)
		switch {
		case out.PkgPath == "encoding/json" && out.Name == "RawMessage":
			return out, nil // unknown
		case out.PkgPath == "time" && out.Name == "Time":
			out.Kind = TypeString
			return out, nil
		}
	}
	if _, ok := t.(*types.TypeParam); ok {
		return nil, fmt.Errorf("type parameter %s has no static type", t)
	}
	if implements(t, "MarshalJSON", true) {
		return out, nil // unknown
	}
	under := t.Underlying()
	if b, ok := under.(*types.Basic); !ok || b.Info()&types.IsString == 0 {
		if implements(t, "MarshalText", true) {
			out.Kind = TypeString
			return out, nil
		}
	}
	switch u := under.(type) {
	case *types.Basic:
		switch {
		case u.Kind() == types.Bool:
			out.Kind = TypeBoolean
		case u.Info()&types.IsString != 0:
			out.Kind = TypeString
		case isNumber(u):
			out.Kind = TypeNumber
		default:
			return nil, fmt.Errorf("type %s is not JSON-encodable", t)
		}
	case *types.Interface:
		out.Kind = TypeUnknown
	case *types.Pointer:
		return w.elem(t, out, TypePointer, u.Elem())
	case *types.Slice:
		if b, ok := u.Elem().Underlying().(*types.Basic); ok && b.Kind() == types.Uint8 {
			out.Kind = TypeString // base64
			return out, nil
		}
		return w.elem(t, out, TypeSlice, u.Elem())
	case *types.Array:
		return w.elem(t, out, TypeArray, u.Elem())
	case *types.Map:
		b, ok := u.Key().Underlying().(*types.Basic)
		if (!ok || (b.Info()&types.IsString == 0 && !isInteger(b))) && !implements(u.Key(), "MarshalText", false) {
			return nil, fmt.Errorf("map key type %s is not JSON-encodable", u.Key())
		}
		return w.elem(t, out, TypeMap, u.Elem())
	case *types.Struct:
		if containsType(w.seen, t) {
			out.Kind = TypeRef // recursive type
			return out, nil
		}
		w.seen = append(w.seen, t)
		defer func() { w.seen = w.seen[:len(w.seen)-1] }()
		var owner *types.TypeName
		if named, ok := t.(*types.Named); ok {
			owner = named.Obj()
		}
		fields, err := w.fields(t, u, owner)
		if err != nil {
			return nil, err
		}
		out.Kind, out.Fields = TypeObject, fields
	default:
		return nil, fmt.Errorf("type %s is not JSON-encodable", t)
	}
	return out, nil
}

// elem fills in out for t, a pointer, slice, array or map of elem.
func (w *typeWalker) elem(t types.Type, out *Type, kind TypeKind, elem types.Type) (*Type, error) {
	// Look back only as far as the enclosing struct: a cycle through a
	// struct ends at the struct, which has an interface to refer to.
	onlyPointers := true
	for _, s := range slices.Backward(w.seen) {
		if _, ok := s.Underlying().(*types.Struct); ok {
			break
		}
		if _, ok := s.Underlying().(*types.Pointer); !ok {
			onlyPointers = false
		}
		if out.Name != "" && types.Identical(s, t) {
			if onlyPointers {
				return nil, fmt.Errorf("type %s points only to itself", t)
			}
			out.Kind = TypeRef
			return out, nil
		}
	}
	w.seen = append(w.seen, t)
	defer func() { w.seen = w.seen[:len(w.seen)-1] }()
	e, err := w.typ(elem)
	if err != nil {
		return nil, err
	}
	out.Kind, out.Elem = kind, e
	return out, nil
}

// fields lists the fields encoding/json would encode for st, including
// promoted fields of embedded structs. st underlies t.
func (w *typeWalker) fields(t types.Type, st *types.Struct, owner *types.TypeName) ([]Field, error) {
	var list fieldList
	// Like encoding/json, walk each struct once, so one that embeds itself
	// ends. A second walk could only find names the list already has.
	walked := []types.Type{t}
	var walk func(st *types.Struct, owner *types.TypeName, depth int) error
	walk = func(st *types.Struct, owner *types.TypeName, depth int) error {
		for i := range st.NumFields() {
			v := st.Field(i)
			tag := parseJSONTag(reflect.StructTag(st.Tag(i)).Get("json"))
			if tag.skip {
				continue
			}
			ft := v.Type()
			if v.Embedded() && tag.name == "" {
				inner := ft
				if p, ok := types.Unalias(inner).(*types.Pointer); ok {
					inner = p.Elem()
				}
				if s, ok := inner.Underlying().(*types.Struct); ok {
					if containsType(walked, inner) {
						continue
					}
					walked = append(walked, inner)
					var innerOwner *types.TypeName
					if named, ok := types.Unalias(inner).(*types.Named); ok {
						innerOwner = named.Obj()
					}
					if err := walk(s, innerOwner, depth+1); err != nil {
						return err
					}
					continue
				}
			}
			if !v.Exported() {
				continue
			}
			f := Field{Name: tag.name, GoName: v.Name(), Optional: tag.optional, Doc: w.docs.fieldDoc(v, owner)}
			if f.Name == "" {
				f.Name = v.Name()
			}
			if b, ok := ft.Underlying().(*types.Basic); ok && tag.quoted {
				f.Quoted = b.Kind() == types.Bool || b.Info()&types.IsString != 0 || isNumber(b)
			}
			typ, err := w.typ(ft)
			if err != nil {
				return fmt.Errorf("field %s: %w", f.Name, err)
			}
			f.Type = typ
			if err := applyGosolidTag(&f, reflect.StructTag(st.Tag(i)).Get("gosolid")); err != nil {
				return fmt.Errorf("field %s: %w", f.Name, err)
			}
			list.add(f, depth)
		}
		return nil
	}
	if err := walk(st, owner, 0); err != nil {
		return nil, err
	}
	return list.fields, nil
}

func containsType(list []types.Type, t types.Type) bool {
	return slices.ContainsFunc(list, func(s types.Type) bool { return types.Identical(s, t) })
}

func isInteger(b *types.Basic) bool {
	return b.Info()&types.IsInteger != 0 && b.Kind() != types.Uintptr && b.Info()&types.IsUntyped == 0
}

func isNumber(b *types.Basic) bool {
	return isInteger(b) || b.Kind() == types.Float32 || b.Kind() == types.Float64
}

// implements reports whether t (or *t, if withPtr) has a method name with
// the signature of MarshalJSON and MarshalText: func() ([]byte, error).
func implements(t types.Type, name string, withPtr bool) bool {
	check := []types.Type{t}
	if withPtr {
		check = append(check, types.NewPointer(t))
	}
	for _, c := range check {
		sel := types.NewMethodSet(c).Lookup(nil, name)
		if sel == nil {
			continue
		}
		sig, ok := sel.Type().(*types.Signature)
		if !ok || sig.Params().Len() != 0 || sig.Results().Len() != 2 {
			continue
		}
		s, ok := sig.Results().At(0).Type().Underlying().(*types.Slice)
		if !ok {
			continue
		}
		if b, ok := s.Elem().Underlying().(*types.Basic); ok && b.Kind() == types.Uint8 &&
			types.Identical(sig.Results().At(1).Type(), types.Universe.Lookup("error").Type()) {
			return true
		}
	}
	return false
}
