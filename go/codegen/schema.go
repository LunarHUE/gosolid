package codegen

import (
	"go/token"
	"strings"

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

// Type kinds. Each matches what encoding/json produces for the Go type.
const (
	// TypeUnknown is any JSON value: interfaces, json.RawMessage and types
	// with their own MarshalJSON.
	TypeUnknown TypeKind = iota
	TypeBoolean
	TypeNumber
	// TypeString includes []byte (base64), time.Time and types that
	// implement encoding.TextMarshaler.
	TypeString
	// TypePointer is Elem or null.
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
	// slice, array or map with no struct in between. It stands for the
	// enclosing type with the same Name and PkgPath.
	TypeRef
)

// Type is a Go type reduced to its JSON shape.
type Type struct {
	Kind TypeKind
	// Elem is the element type of pointers, slices, arrays and maps.
	Elem *Type
	// Fields are the members of an object, in encoding order, with
	// promoted fields of embedded structs inlined.
	Fields []Field
	// Name and PkgPath name a defined Go type. Both are empty for
	// unnamed types such as []string or struct{...}.
	Name    string
	PkgPath string
	// Doc is the doc comment of a defined type, when the source is
	// available.
	Doc string
}

// Field is one encoded member of an object.
type Field struct {
	// Name is the JSON key.
	Name string
	// GoName is the Go field name.
	GoName string
	// Optional is set by the omitempty and omitzero tag options.
	Optional bool
	// Quoted is set by the string tag option on a scalar field, which
	// encodes the value as a JSON string.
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
	return jsonTag{
		name:     name,
		optional: hasOpt(opts, "omitempty") || hasOpt(opts, "omitzero"),
		quoted:   hasOpt(opts, "string"),
	}
}

func hasOpt(opts, want string) bool {
	for o := range strings.SplitSeq(opts, ",") {
		if o == want {
			return true
		}
	}
	return false
}

// fieldList collects the fields of a struct and the structs it embeds,
// following encoding/json: a field of the outer struct wins over a
// promoted one. encoding/json drops two promoted fields with the same
// name; this keeps the first.
type fieldList struct {
	fields []Field
	index  map[string]int
}

func (l *fieldList) add(f Field, depth int) {
	if l.index == nil {
		l.index = map[string]int{}
	}
	if i, ok := l.index[f.Name]; ok {
		if depth == 0 {
			l.fields[i] = f
		}
		return
	}
	l.index[f.Name] = len(l.fields)
	l.fields = append(l.fields, f)
}
