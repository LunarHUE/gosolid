package codegen

import (
	"go/token"
	"strings"
	"unicode"

	"github.com/lunarhue/gosolid/go/gosolid"
)

// Schema is the language-neutral description of an app's capabilities
// and middlewares. [Generate] builds one by reflecting on a running app,
// [AnalyzeDir] builds one from Go source, and [EmitSchema] renders it.
// Both lists are sorted by name.
type Schema struct {
	Capabilities []CapabilitySchema
	Middlewares  []MiddlewareSchema
}

// CapabilitySchema describes a loader or capability.
type CapabilitySchema struct {
	Name string
	Kind gosolid.Kind
	// Input is struct{} for loaders made with NewLoaderNoInput.
	Input *Type
	// Output is unknown for capabilities, whose handlers return
	// json.RawMessage.
	Output *Type
	// Pos is where the analyzer found the registration. It is the zero
	// Position for schemas built by reflection.
	Pos token.Position
}

// MiddlewareSchema describes a middleware.
type MiddlewareSchema struct {
	Name string
	Rule *Type
	// Context is the client value type, C in Middleware[R, S, C], or nil
	// for a middleware whose C is gosolid.NoClient. The server value never
	// reaches the client, so the schema leaves it out.
	Context *Type
	Pos     token.Position
}

// TypeKind is the JSON shape of a [Type].
type TypeKind uint8

// Type kinds. Each matches what encoding/json produces for the Go type, or
// for an input or rule, what it accepts.
const (
	// TypeUnknown is any JSON value: interfaces, json.RawMessage and types
	// with their own MarshalJSON, or UnmarshalJSON in an input or rule.
	TypeUnknown TypeKind = iota
	TypeBoolean
	// TypeNumber includes json.Number.
	TypeNumber
	// TypeString includes time.Time and types that implement
	// encoding.TextMarshaler, or encoding.TextUnmarshaler in an input or
	// rule.
	TypeString
	// TypePointer is Elem or null. Besides Go pointers, that covers
	// []byte, which is a base64 string or null, and interfaces that
	// include encoding.TextMarshaler. Both have a string Elem.
	TypePointer
	// TypeSlice is an array of Elem, or null for a nil slice.
	TypeSlice
	// TypeArray is a fixed-size Go array of Elem.
	TypeArray
	// TypeMap is an object with string keys and Elem values, or null.
	TypeMap
	// TypeObject is a struct with Fields.
	TypeObject
	// TypeRef is a type that contains itself: a struct, or a pointer,
	// slice, array or map with no struct in between. Up says which
	// enclosing type it stands for.
	TypeRef
	// TypeNever is a field of an input or rule that the client must leave
	// out, because encoding/json can't decode it. The field is Optional.
	TypeNever
)

// Type is a Go type reduced to its JSON shape.
type Type struct {
	Kind TypeKind
	// Elem is the element type of pointers, slices, arrays and maps. A
	// []byte has a string Elem.
	Elem *Type
	// Fields are the members of an object, in encoding order, with
	// promoted fields of embedded structs inlined.
	Fields []Field
	// Name and PkgPath name a defined Go type. Both are empty for
	// unnamed types such as []string or struct{...}. The Name of a generic
	// instance includes its type arguments, as in Page[example.com/api.User].
	Name    string
	PkgPath string
	// Doc is the doc comment of a defined type, when the source is
	// available.
	Doc string
	// Up is how many levels out the type a TypeRef stands for is, counting
	// each enclosing Type through Elem and Fields. The Type directly around
	// the reference is 1. If Up is 0, the reference stands for the nearest
	// enclosing type with the same Name and PkgPath.
	Up int
	// Unaddressable is set on an output that encodes differently from other
	// values of its Go type, because encoding/json can't take its address
	// and so can't call a MarshalText method declared on the pointer.
	Unaddressable bool
	// Instance tells apart the Go types that share Name and PkgPath, such as
	// two declared in different functions. Its value has no other meaning. It
	// is 0 if unknown.
	Instance int
	// Idents are the TypeScript names that gosolid 0.3.3 would give this Go
	// type in the same app, except that instances of a generic type with
	// several are named after their type arguments. [EmitSchema] gives the first to one shape of the
	// type and gives none of them to another type.
	Idents []string
}

// variant tells apart the JSON shapes one Go type can have.
type variant uint8

const (
	variantDefault variant = iota
	// variantNoAddr is an output whose address encoding/json can't take,
	// where that changes its shape.
	variantNoAddr
	variantInput
	// variantFields is an input whose Unmarshal methods encoding/json can't
	// call.
	variantFields
)

// nullableString makes t a string or null.
func nullableString(t *Type) *Type {
	t.Kind, t.Elem = TypePointer, &Type{Kind: TypeString}
	return t
}

// Field is one encoded member of an object.
type Field struct {
	// Name is the JSON key.
	Name string
	// GoName is the Go field name.
	GoName string
	// Optional is set by the omitempty and omitzero tag options, and on a
	// field promoted through an embedded pointer, which may be nil.
	Optional bool
	// Quoted is set by the string tag option on a scalar field or a pointer
	// to one, which encodes the value as a JSON string and decodes it from
	// one. A nil pointer is still null.
	Quoted bool
	Type   *Type
	Doc    string
	// Enum lists the only values a string field takes, from a
	// gosolid:"enum=a|b" tag. The field's TypeScript type is the union of
	// those string literals.
	Enum []string
	// NonNullWhen is set by a gosolid:"nonnull=field:a|b" tag on a top-level
	// field of a middleware context. It says the field is present and not
	// null whenever the route's rule sets field to one of the values.
	NonNullWhen *Narrowing
}

// Narrowing ties a context field to values of one rule field.
type Narrowing struct {
	// RuleField is the JSON name of a top-level field of the rule. It
	// must have an Enum.
	RuleField string
	// Values are the rule values that guarantee the context field.
	Values []string
}

// jsonTag holds the parts of a json struct tag that change the encoding.
type jsonTag struct {
	skip     bool
	name     string
	optional bool
	quoted   bool
}

func parseJSONTag(tag string) jsonTag {
	if tag == "-" {
		return jsonTag{skip: true}
	}
	name, opts, _ := strings.Cut(tag, ",")
	if !isValidTag(name) {
		name = ""
	}
	return jsonTag{
		name:     name,
		optional: hasOpt(opts, "omitempty") || hasOpt(opts, "omitzero"),
		quoted:   hasOpt(opts, "string"),
	}
}

// isValidTag is encoding/json's rule for tag names. It ignores a name that
// breaks the rule but keeps the tag's options.
func isValidTag(s string) bool {
	for _, c := range s {
		if !strings.ContainsRune("!#$%&()*+-./:;<=>?@[]^_{|}~ ", c) && !unicode.IsLetter(c) && !unicode.IsDigit(c) {
			return false
		}
	}
	return s != ""
}

func hasOpt(opts, want string) bool {
	for o := range strings.SplitSeq(opts, ",") {
		if o == want {
			return true
		}
	}
	return false
}
