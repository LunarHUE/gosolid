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

// nameRE is gosolid's rule for server function and middleware names.
var nameRE = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_-]*(\.[A-Za-z][A-Za-z0-9_-]*)*$`)

// AnalyzeFiles builds a [Schema] from a type-checked package. It finds
// every call to (*gosolid.App).Handle and (*gosolid.App).Use in files and
// reads the endpoint's input and output types from its static type, so
// the second argument must have type *gosolid.Func or *gosolid.Middleware,
// not the Endpoint or Interceptor interface. Names must be constant strings.
//
// A function's kind isn't part of its type, so it comes from the constructor
// call, which may be the argument itself or what a variable is set to once.
// When the analyzer can't find that call, a function that returns
// json.RawMessage counts as a raw loader and any other as a loader.
//
// info must have Types, Defs, Uses and Selections filled in. Doc comments come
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
		fset:    fset,
		info:    info,
		docs:    newDocIndex(source),
		callsAt: map[string]token.Position{},
		mwsAt:   map[string]token.Position{},
		inits:   varInits(files, info),
	}
	a.names = &namer[types.Type]{goTypes: goTypes[types.Type]{
		oldShape: goOldShape,
		fields:   (&typeWalker{docs: a.docs}).structFields,
		same:     types.Identical,
		isScalar: isGoScalar,
	}}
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
	a.names.finish()
	slices.SortFunc(a.schema.Calls, func(x, y CallSchema) int { return strings.Compare(x.Name, y.Name) })
	slices.SortFunc(a.schema.Middlewares, func(x, y MiddlewareSchema) int { return strings.Compare(x.Name, y.Name) })
	if err := validate(a.schema); err != nil {
		return Schema{}, err
	}
	return a.schema, nil
}

type analyzer struct {
	fset    *token.FileSet
	info    *types.Info
	docs    *docIndex
	names   *namer[types.Type]
	schema  Schema
	errs    []error
	callsAt map[string]token.Position
	mwsAt   map[string]token.Position
	inits   map[types.Object]ast.Expr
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
	what := "call"
	if fn.Name() == "Use" {
		what = "middleware"
	}
	name, ok := a.name(what, args[0])
	if !ok {
		return
	}
	pos := a.fset.Position(call.Pos())
	seen := a.callsAt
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
	want := "Func"
	if what == "middleware" {
		want = "Middleware"
	}
	if named == nil || named.Obj().Name() != want {
		a.errorf(args[1].Pos(), "%s %q: the argument has static type %s, which hides its Go types; pass *gosolid.%s directly or through a variable or field of that type",
			what, name, a.typeString(tv.Type), want)
		return
	}
	targs := named.TypeArgs()
	// arg converts the i'th type argument, reporting failures against
	// the endpoint argument.
	ok = true
	arg := func(i int, role string) *Type {
		input := role == "input" || role == "rule"
		w := &typeWalker{docs: a.docs, names: a.names, input: input}
		t, err := w.typ(targs.At(i), input)
		if err != nil {
			a.errorf(args[1].Pos(), "%s %q %s: %v", what, name, role, err)
			ok = false
			return nil
		}
		a.names.root(targs.At(i))
		return t
	}
	switch named.Obj().Name() {
	case "Func":
		in, out := arg(0, "input"), arg(1, "output")
		if ok {
			a.schema.Calls = append(a.schema.Calls, CallSchema{Name: name, Kind: a.funcKind(args[1], targs.At(1)), Input: in, Output: out, Pos: pos})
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

// funcKind returns the kind of the *gosolid.Func e, which returns out.
func (a *analyzer) funcKind(e ast.Expr, out types.Type) gosolid.FuncKind {
	if kind, ok := a.constructedKind(e); ok {
		return kind
	}
	if named, ok := types.Unalias(out).(*types.Named); ok && isObj(named.Obj(), "encoding/json", "RawMessage") {
		return gosolid.KindRawLoader
	}
	return gosolid.KindLoader
}

// constructedKind reads the kind from the gosolid constructor call that makes
// e. It reports false if it can't find the call or read its options.
func (a *analyzer) constructedKind(e ast.Expr) (gosolid.FuncKind, bool) {
	// Variables can be set to each other in a circle.
	seen := map[types.Object]bool{}
	for {
		id, ok := ast.Unparen(e).(*ast.Ident)
		if !ok {
			break
		}
		obj := a.info.Uses[id]
		init := a.inits[obj]
		if init == nil || seen[obj] {
			return "", false
		}
		seen[obj] = true
		e = init
	}
	call, ok := ast.Unparen(e).(*ast.CallExpr)
	if !ok || call.Ellipsis.IsValid() || len(call.Args) == 0 {
		return "", false
	}
	var kind gosolid.FuncKind
	switch a.gosolidFunc(call) {
	case "NewFunc", "NewLoader", "NewLoaderNoInput":
		kind = gosolid.KindLoader
	case "NewRawLoader":
		kind = gosolid.KindRawLoader
	default:
		return "", false
	}
	for _, arg := range call.Args[1:] {
		opt, ok := ast.Unparen(arg).(*ast.CallExpr)
		if !ok || len(opt.Args) != 1 || a.gosolidFunc(opt) != "WithKind" {
			return "", false
		}
		v := a.info.Types[opt.Args[0]].Value
		if v == nil || v.Kind() != constant.String {
			return "", false
		}
		kind = gosolid.FuncKind(constant.StringVal(v))
	}
	return kind, true
}

// gosolidFunc returns the name of the gosolid package function call calls,
// or "".
func (a *analyzer) gosolidFunc(call *ast.CallExpr) string {
	fun := ast.Unparen(call.Fun)
	// NewLoader[In, Out](...) names its type arguments.
	switch x := fun.(type) {
	case *ast.IndexExpr:
		fun = ast.Unparen(x.X)
	case *ast.IndexListExpr:
		fun = ast.Unparen(x.X)
	}
	var id *ast.Ident
	switch x := fun.(type) {
	case *ast.Ident:
		id = x
	case *ast.SelectorExpr:
		id = x.Sel
	default:
		return ""
	}
	fn, ok := a.info.Uses[id].(*types.Func)
	if !ok || fn.Signature().Recv() != nil || !isGosolid(fn, fn.Name()) {
		return ""
	}
	return fn.Name()
}

// varInits maps each variable that files set exactly once to the expression
// they set it to. A variable set more than once maps to nil.
func varInits(files []*ast.File, info *types.Info) map[types.Object]ast.Expr {
	inits := map[types.Object]ast.Expr{}
	set := func(id *ast.Ident, value ast.Expr) {
		obj := info.ObjectOf(id)
		if obj == nil {
			return
		}
		if _, again := inits[obj]; again {
			value = nil
		}
		inits[obj] = value
	}
	for _, f := range files {
		ast.Inspect(f, func(n ast.Node) bool {
			switch n := n.(type) {
			case *ast.ValueSpec:
				for i, id := range n.Names {
					if len(n.Values) == len(n.Names) {
						set(id, n.Values[i])
					}
				}
			case *ast.AssignStmt:
				for i, lhs := range n.Lhs {
					id, ok := ast.Unparen(lhs).(*ast.Ident)
					if !ok {
						continue
					}
					if len(n.Rhs) == len(n.Lhs) {
						set(id, n.Rhs[i])
					} else {
						set(id, nil)
					}
				}
			}
			return true
		})
	}
	return inits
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

// gosolidInstance returns the named type behind *gosolid.Func[...] or
// *gosolid.Middleware[...], or nil.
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
	case "Func":
		if named.TypeArgs().Len() == 2 {
			return named
		}
	case "Middleware":
		if named.TypeArgs().Len() == 3 {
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
	return isObj(obj, gosolidPath, name)
}

func isObj(obj types.Object, pkgPath, name string) bool {
	return obj.Pkg() != nil && obj.Pkg().Path() == pkgPath && obj.Name() == name
}

// typeWalker reduces go/types types to [Type], mirroring the reflection
// rules in codegen.go.
type typeWalker struct {
	docs  *docIndex
	names *namer[types.Type]
	// input is as for reflector.
	input bool
	// seen holds the structs, pointers, slices, arrays and maps on the
	// current path, to stop recursion.
	seen []seenGoType
}

// seenGoType is a type and the variant of its JSON shape.
type seenGoType struct {
	types.Type
	variant variant
}

func (s seenGoType) is(t seenGoType) bool {
	return s.variant == t.variant && types.Identical(s.Type, t.Type)
}

// typ reduces t to its JSON shape. addr is as for [reflector.typ].
func (w *typeWalker) typ(t types.Type, addr bool) (*Type, error) {
	t = types.Unalias(t)
	here := seenGoType{t, w.variantOf(t, addr)}
	out := &Type{Unaddressable: here.variant == variantNoAddr}
	if named, ok := t.(*types.Named); ok {
		obj := named.Obj()
		out.Name = goName(named)
		if obj.Pkg() != nil {
			out.PkgPath = obj.Pkg().Path()
		}
		out.Doc = w.docs.typeDoc(obj)
		w.names.add(t, out)
		switch {
		case out.PkgPath == "encoding/json" && out.Name == "RawMessage":
			return out, nil // unknown
		case out.PkgPath == "encoding/json" && out.Name == "Number":
			out.Kind = TypeNumber
			return out, nil
		case out.PkgPath == "time" && out.Name == "Time":
			out.Kind = TypeString
			return out, nil
		}
	}
	if _, ok := t.(*types.TypeParam); ok {
		return nil, fmt.Errorf("type parameter %s has no static type", t)
	}
	customJSON, customText := w.methods(t, addr)
	if customJSON && !isTimePointer(t) {
		return out, nil // unknown
	}
	under := t.Underlying()
	if customText {
		switch {
		case isString(under), isPointer(under):
			// Both get their type below: a string encodes as one either
			// way, and a nil pointer is null without a call to the method.
		case types.IsInterface(t):
			return nullableString(out), nil
		default:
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
		return w.elem(here, out, TypePointer, u.Elem(), true)
	case *types.Slice:
		if isUint8(u.Elem()) {
			if customJSON, customText := w.methods(types.Unalias(u.Elem()), true); !customJSON && !customText {
				return nullableString(out), nil // base64
			}
		}
		return w.elem(here, out, TypeSlice, u.Elem(), true)
	case *types.Array:
		return w.elem(here, out, TypeArray, u.Elem(), addr)
	case *types.Map:
		b, ok := u.Key().Underlying().(*types.Basic)
		if !ok || b.Info()&types.IsString == 0 && !isInteger(b) {
			if w.input && !types.Implements(types.NewPointer(u.Key()), textUnmarshaler) {
				return nil, fmt.Errorf("map key type %s is not JSON-decodable; it needs an UnmarshalText method", u.Key())
			}
			if !w.input && !types.Implements(u.Key(), textMarshaler) {
				return nil, fmt.Errorf("map key type %s is not JSON-encodable", u.Key())
			}
		}
		return w.elem(here, out, TypeMap, u.Elem(), false)
	case *types.Struct:
		return w.object(here, addr, out)
	default:
		return nil, fmt.Errorf("type %s is not JSON-encodable", t)
	}
	return out, nil
}

// object fills in out for the struct t.
func (w *typeWalker) object(t seenGoType, addr bool, out *Type) (*Type, error) {
	if i := slices.IndexFunc(w.seen, t.is); i >= 0 {
		out.Kind, out.Up = TypeRef, len(w.seen)-i // recursive type
		return out, nil
	}
	w.seen = append(w.seen, t)
	defer func() { w.seen = w.seen[:len(w.seen)-1] }()
	fields, err := w.fields(t.Type, addr)
	if err != nil {
		return nil, err
	}
	out.Kind, out.Fields = TypeObject, fields
	return out, nil
}

// elem fills in out for t, a pointer, slice, array or map of elem.
// addr says whether elem is addressable.
func (w *typeWalker) elem(t seenGoType, out *Type, kind TypeKind, elem types.Type, addr bool) (*Type, error) {
	// Look back only as far as the enclosing struct: a cycle through a
	// struct ends at the struct, which has an interface to refer to.
	onlyPointers := true
	for i, s := range slices.Backward(w.seen) {
		if _, ok := s.Underlying().(*types.Struct); ok {
			break
		}
		if _, ok := s.Underlying().(*types.Pointer); !ok {
			onlyPointers = false
		}
		if out.Name != "" && s.is(t) {
			if onlyPointers {
				return nil, fmt.Errorf("type %s points only to itself", t.Type)
			}
			out.Kind, out.Up = TypeRef, len(w.seen)-i
			return out, nil
		}
	}
	w.seen = append(w.seen, t)
	defer func() { w.seen = w.seen[:len(w.seen)-1] }()
	if w.input {
		addr = kind == TypePointer
	}
	e, err := w.typ(elem, addr)
	if err != nil {
		return nil, err
	}
	out.Kind, out.Elem = kind, e
	return out, nil
}

// fields lists the fields encoding/json would encode for struct t,
// including promoted fields of embedded structs. addr is as for typ.
func (w *typeWalker) fields(t types.Type, addr bool) ([]Field, error) {
	var out []Field
	for _, sf := range selectFields(t, w.structFields, types.Identical) {
		if w.input && sf.undecodable {
			out = append(out, sf.neverField())
			continue
		}
		f := sf.field()
		typ, err := w.fieldType(sf, addr)
		if err != nil {
			return nil, fmt.Errorf("field %s: %w", f.Name, err)
		}
		f.Type = typ
		setQuoted(&f, sf, isGoScalar(sf.base), w.input)
		if err := applyGosolidTag(&f, sf.tag.Get("gosolid"), newEnumRule(sf, goOldShape(sf.typ).kind, isString(sf.typ), w.input)); err != nil {
			return nil, fmt.Errorf("field %s: %w", f.Name, err)
		}
		out = append(out, f)
	}
	return out, nil
}

// fieldType is [reflector.fieldType] for a go/types type.
func (w *typeWalker) fieldType(sf selectedField[types.Type], addr bool) (*Type, error) {
	if !w.input {
		return w.typ(sf.typ, addr || sf.viaPointer)
	}
	if sf.embedded && !sf.exported {
		t, out := types.Unalias(sf.typ), &Type{}
		if named, ok := t.(*types.Named); ok {
			out.Name, out.PkgPath = goName(named), named.Obj().Pkg().Path()
			out.Doc = w.docs.typeDoc(named.Obj())
			w.names.add(t, out)
		}
		return w.object(seenGoType{t, variantFields}, false, out)
	}
	return w.typ(sf.typ, false)
}

// structFields lists the fields struct t itself declares.
func (w *typeWalker) structFields(t types.Type) []structField[types.Type] {
	st, ok := t.Underlying().(*types.Struct)
	if !ok {
		return nil
	}
	var owner *types.TypeName
	if named, ok := types.Unalias(t).(*types.Named); ok {
		owner = named.Obj()
	}
	out := make([]structField[types.Type], st.NumFields())
	for i := range out {
		v := st.Field(i)
		f := structField[types.Type]{
			name:     v.Name(),
			tag:      reflect.StructTag(st.Tag(i)),
			typ:      v.Type(),
			doc:      w.docs.fieldDoc(v, owner),
			exported: v.Exported(),
			embedded: v.Embedded(),
			base:     v.Type(),
		}
		if p, ok := types.Unalias(f.typ).(*types.Pointer); ok {
			f.base, f.pointer = p.Elem(), true
		}
		_, f.isStruct = f.base.Underlying().(*types.Struct)
		out[i] = f
	}
	return out
}

func isInteger(b *types.Basic) bool {
	return b.Info()&types.IsInteger != 0 && b.Info()&types.IsUntyped == 0
}

func isNumber(b *types.Basic) bool {
	return isInteger(b) || b.Kind() == types.Float32 || b.Kind() == types.Float64
}

func isUint8(t types.Type) bool {
	b, ok := t.Underlying().(*types.Basic)
	return ok && b.Kind() == types.Uint8
}

func isString(t types.Type) bool {
	b, ok := t.Underlying().(*types.Basic)
	return ok && b.Info()&types.IsString != 0
}

func isPointer(t types.Type) bool {
	_, ok := t.Underlying().(*types.Pointer)
	return ok
}

// isTimePointer reports whether t is *time.Time.
func isTimePointer(t types.Type) bool {
	p, ok := t.(*types.Pointer)
	if !ok {
		return false
	}
	named, ok := types.Unalias(p.Elem()).(*types.Named)
	return ok && named.Obj().Pkg() != nil && named.Obj().Pkg().Path() == "time" && named.Obj().Name() == "Time"
}

// The interfaces encoding/json looks for. They are built here because the
// analyzed package need not import the packages that declare them.
var (
	bytesType       = types.NewSlice(types.Typ[types.Uint8])
	errorType       = types.Universe.Lookup("error").Type()
	jsonMarshaler   = oneMethod("MarshalJSON", nil, []types.Type{bytesType, errorType})
	textMarshaler   = oneMethod("MarshalText", nil, []types.Type{bytesType, errorType})
	jsonUnmarshaler = oneMethod("UnmarshalJSON", []types.Type{bytesType}, []types.Type{errorType})
	textUnmarshaler = oneMethod("UnmarshalText", []types.Type{bytesType}, []types.Type{errorType})
)

func oneMethod(name string, params, results []types.Type) *types.Interface {
	tuple := func(list []types.Type) *types.Tuple {
		vars := make([]*types.Var, len(list))
		for i, t := range list {
			vars[i] = types.NewParam(token.NoPos, nil, "", t)
		}
		return types.NewTuple(vars...)
	}
	sig := types.NewSignatureType(nil, nil, nil, tuple(params), tuple(results), false)
	return types.NewInterfaceType([]*types.Func{types.NewFunc(token.NoPos, nil, name, sig)}, nil).Complete()
}

// hasMethod reports whether t or *t implements iface.
func hasMethod(t types.Type, iface *types.Interface) bool {
	return types.Implements(t, iface) || types.Implements(types.NewPointer(t), iface)
}

// methods is [reflector.methods] for a go/types type.
func (w *typeWalker) methods(t types.Type, addr bool) (customJSON, customText bool) {
	if !w.input {
		return hasMethod(t, jsonMarshaler), types.Implements(t, textMarshaler) || addr && hasMethod(t, textMarshaler)
	}
	_, named := t.(*types.Named)
	if types.IsInterface(t) || !isPointer(t) && !named && !addr {
		return false, false
	}
	return hasMethod(t, jsonUnmarshaler), hasMethod(t, textUnmarshaler)
}

// variantOf is [reflector.variantOf] for a go/types type.
func (w *typeWalker) variantOf(t types.Type, addr bool) variant {
	if w.input {
		return variantInput
	}
	if !addr && w.needsAddr(t) {
		return variantNoAddr
	}
	return variantDefault
}

// needsAddr is [needsAddr] for a go/types type.
func (w *typeWalker) needsAddr(t types.Type) bool {
	if hasMethod(t, jsonMarshaler) || types.Implements(t, textMarshaler) {
		return false
	}
	if hasMethod(t, textMarshaler) {
		return !isString(t)
	}
	switch u := t.Underlying().(type) {
	case *types.Array:
		return w.needsAddr(u.Elem())
	case *types.Struct:
		return slices.ContainsFunc(selectFields(t, w.structFields, types.Identical), func(f selectedField[types.Type]) bool {
			return !f.viaPointer && w.needsAddr(f.typ)
		})
	}
	return false
}

func isGoScalar(t types.Type) bool {
	b, ok := t.Underlying().(*types.Basic)
	return ok && (b.Kind() == types.Bool || b.Info()&types.IsString != 0 || isNumber(b))
}

// goOldShape is reflectOldShape for a go/types type.
func goOldShape(t types.Type) oldShape[types.Type] {
	t = types.Unalias(t)
	var out oldShape[types.Type]
	if named, ok := t.(*types.Named); ok {
		out.name = goName(named)
		if named.Obj().Pkg() != nil {
			out.pkgPath = named.Obj().Pkg().Path()
		}
	}
	switch {
	case out.pkgPath == "encoding/json" && out.name == "RawMessage":
		return out
	case out.pkgPath == "time" && out.name == "Time":
		out.kind = TypeString
		return out
	case hasMethod(t, jsonMarshaler):
		return out
	case hasMethod(t, textMarshaler):
		out.kind = TypeString
		return out
	}
	switch u := t.Underlying().(type) {
	case *types.Basic:
		switch {
		case u.Kind() == types.Bool:
			out.kind = TypeBoolean
		case isString(u):
			out.kind = TypeString
		case isNumber(u):
			out.kind = TypeNumber
		}
	case *types.Pointer:
		out.kind, out.elem = TypePointer, u.Elem()
	case *types.Slice:
		if isUint8(u.Elem()) {
			out.kind = TypeString
		} else {
			out.kind, out.elem = TypeSlice, u.Elem()
		}
	case *types.Array:
		out.kind, out.elem = TypeArray, u.Elem()
	case *types.Map:
		out.kind, out.elem = TypeMap, u.Elem()
	case *types.Struct:
		out.kind = TypeObject
	}
	return out
}
