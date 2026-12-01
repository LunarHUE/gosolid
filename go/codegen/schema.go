package codegen

import (
	"bytes"
	"fmt"
	"go/token"
	"strconv"
	"strings"

	"github.com/lunarhue/solidgo/go/solidgo"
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
	Kind solidgo.Kind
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
	Name    string
	Rule    *Type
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
	// TypeRef is a struct that contains itself. It stands for the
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
}

// EmitSchema renders s as capabilities.gen.ts. The output is stable: the
// same schema always produces the same bytes.
func EmitSchema(s Schema) []byte {
	var b bytes.Buffer
	b.WriteString(Header)
	b.WriteString("\nexport interface ServerCapabilities {\n")
	for _, c := range s.Capabilities {
		fmt.Fprintf(&b, "  %s: {\n    kind: %q;\n    input: %s;\n    output: %s;\n  };\n",
			strconv.Quote(c.Name), string(c.Kind), tsType(c.Input, 4), tsType(c.Output, 4))
	}
	b.WriteString("}\n\nexport interface ServerMiddleware {\n")
	for _, m := range s.Middlewares {
		fmt.Fprintf(&b, "  %s: {\n    rule: %s;\n    context: %s;\n  };\n",
			strconv.Quote(m.Name), tsType(m.Rule, 4), tsType(m.Context, 4))
	}
	b.WriteString("}\n")
	return b.Bytes()
}

// tsType renders t as a TypeScript type. indent is the number of spaces
// before the line the type starts on; object members go two deeper.
func tsType(t *Type, indent int) string {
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
		return tsType(t.Elem, indent) + " | null"
	case TypeSlice, TypeArray:
		inner := tsType(t.Elem, indent)
		if strings.Contains(inner, " ") {
			inner = "(" + inner + ")"
		}
		if t.Kind == TypeSlice {
			return inner + "[] | null"
		}
		return inner + "[]"
	case TypeMap:
		return "Record<string, " + tsType(t.Elem, indent) + "> | null"
	case TypeObject:
		return tsObject(t.Fields, indent)
	default:
		return "unknown"
	}
}

func tsObject(fields []Field, indent int) string {
	if len(fields) == 0 {
		return "Record<string, never>"
	}
	pad := strings.Repeat(" ", indent+2)
	var b strings.Builder
	b.WriteString("{\n")
	for _, f := range fields {
		ft := "string"
		if !f.Quoted {
			ft = tsType(f.Type, indent+2)
		}
		opt := ""
		if f.Optional {
			opt = "?"
		}
		fmt.Fprintf(&b, "%s%s%s: %s;\n", pad, propName(f.Name), opt, ft)
	}
	b.WriteString(strings.Repeat(" ", indent) + "}")
	return b.String()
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

// propName quotes a property name unless it is a plain identifier.
func propName(s string) string {
	for i, r := range s {
		ok := r == '_' || r == '$' || (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (i > 0 && r >= '0' && r <= '9')
		if !ok {
			return strconv.Quote(s)
		}
	}
	if s == "" {
		return `""`
	}
	return s
}
