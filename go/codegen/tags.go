package codegen

import (
	"errors"
	"fmt"
	"go/token"
	"slices"
	"strings"
)

// enumRule says which fields may have an enum besides those typed as
// strings.
type enumRule struct {
	// json.Number accepts numeric strings on input but encodes as a number.
	stringInput bool
	// text says that the field's Go type is written as a string, so an enum
	// may describe it even if its own UnmarshalJSON made it unknown, or if it
	// is a string or null.
	text bool
	// null says that the Go type is a pointer.
	null bool
}

// newEnumRule returns the rule for sf, whose Go type releases up to 0.3.3
// gave the kind old. isString reports whether it is a string in Go.
func newEnumRule[T any](sf selectedField[T], old TypeKind, isString, input bool) enumRule {
	stringInput := input && isString
	return enumRule{stringInput: stringInput, text: old == TypeString || stringInput, null: sf.pointer}
}

// applyGosolidTag reads a gosolid struct tag into f, whose Type and
// Quoted are already set. The tag holds comma-separated options:
//
//	enum=a|b       the string field only takes the values a and b
//	nonnull=k:a|b  the context field is set and not null when rule field k is a or b
func applyGosolidTag(f *Field, tag string, rule enumRule) error {
	if tag == "" {
		return nil
	}
	seen := map[string]bool{}
	for opt := range strings.SplitSeq(tag, ",") {
		key, val, ok := strings.Cut(opt, "=")
		if !ok {
			return fmt.Errorf("gosolid tag option %q is not key=value", opt)
		}
		if seen[key] {
			return fmt.Errorf("gosolid tag repeats %s", key)
		}
		seen[key] = true
		switch key {
		case "enum":
			if f.Type != nil && ((rule.text && f.Type.Kind == TypeUnknown) || (rule.stringInput && f.Type.Kind == TypeNumber)) {
				f.Type.Kind = TypeString
				if rule.null {
					nullableString(f.Type)
				}
			}
			if f.Type != nil && f.Type.Unaddressable && !f.Quoted {
				return errors.New("gosolid enum applies only to string fields; encoding/json can't take this value's address, so it skips a MarshalText method with a pointer receiver. Give the method a value receiver, or send a pointer to the struct")
			}
			nullable := rule.text && f.Type != nil && f.Type.Kind == TypePointer && f.Type.Elem.Kind == TypeString
			if f.Type == nil || f.Type.Kind != TypeString && !nullable || f.Quoted {
				return errors.New("gosolid enum applies only to string fields")
			}
			vals, err := tagValues(val)
			if err != nil {
				return fmt.Errorf("gosolid enum: %w", err)
			}
			f.Enum = vals
		case "nonnull":
			ruleField, list, ok := strings.Cut(val, ":")
			if !ok || ruleField == "" {
				return fmt.Errorf("gosolid nonnull %q is not field:value|value", val)
			}
			vals, err := tagValues(list)
			if err != nil {
				return fmt.Errorf("gosolid nonnull: %w", err)
			}
			f.NonNullWhen = &Narrowing{RuleField: ruleField, Values: vals}
		default:
			return fmt.Errorf("unknown gosolid tag option %q", key)
		}
	}
	return nil
}

// tagValues splits a|b|c, rejecting empty and repeated values.
func tagValues(s string) ([]string, error) {
	vals := strings.Split(s, "|")
	for i, v := range vals {
		if v == "" {
			return nil, fmt.Errorf("empty value in %q", s)
		}
		if slices.Contains(vals[:i], v) {
			return nil, fmt.Errorf("value %q repeats", v)
		}
	}
	return vals, nil
}

// validate checks the gosolid tags that only make sense in context: a
// nonnull field must be a top-level field of a middleware context, and its
// rule field must be a required enum that lists every value it names.
func validate(s Schema) error {
	var errs []error
	report := func(pos token.Position, format string, args ...any) {
		msg := fmt.Sprintf(format, args...)
		if pos.IsValid() {
			msg = pos.String() + ": " + msg
		}
		errs = append(errs, errors.New(msg))
	}
	for _, c := range s.Capabilities {
		for _, t := range []*Type{c.Input, c.Output} {
			eachField(t, "", func(path string, _ Field) {
				report(c.Pos, "capability %q: field %s: gosolid nonnull applies only to middleware context fields", c.Name, path)
			})
		}
	}
	for _, m := range s.Middlewares {
		bad := func(format string, args ...any) {
			report(m.Pos, "middleware %q: "+format, append([]any{m.Name}, args...)...)
		}
		eachField(m.Rule, "", func(path string, _ Field) {
			bad("rule field %s: gosolid nonnull applies only to context fields", path)
		})
		if m.Context == nil || m.Context.Kind != TypeObject {
			eachField(m.Context, "", func(path string, _ Field) {
				bad("context field %s: gosolid nonnull applies only to top-level fields of a struct context", path)
			})
			continue
		}
		discriminant := ""
		for _, f := range m.Context.Fields {
			eachField(f.Type, f.Name, func(path string, _ Field) {
				bad("context field %s: gosolid nonnull applies only to top-level context fields", path)
			})
			n := f.NonNullWhen
			if n == nil {
				continue
			}
			if discriminant != "" && n.RuleField != discriminant {
				bad("context fields narrow on both %s and %s; narrow on one rule field", discriminant, n.RuleField)
				continue
			}
			discriminant = n.RuleField
			if !f.Optional && !nullable(f.Type) {
				bad("context field %s is never null or missing, so gosolid nonnull does nothing", f.Name)
			}
			rf, ok := ruleField(m.Rule, n.RuleField)
			switch {
			case !ok:
				bad("context field %s narrows on rule field %s, which the rule does not have", f.Name, n.RuleField)
			case rf.Type != nil && rf.Type.Kind == TypeNever:
				bad("context field %s narrows on rule field %s, which encoding/json can't decode through an embedded pointer to an unexported struct; export the struct or embed it by value", f.Name, n.RuleField)
			case len(rf.Enum) == 0:
				bad("context field %s narrows on rule field %s, which needs a gosolid enum tag", f.Name, n.RuleField)
			case rf.Optional:
				bad("context field %s narrows on rule field %s, which must not be omitempty or promoted through an embedded pointer", f.Name, n.RuleField)
			default:
				for _, v := range n.Values {
					if !slices.Contains(rf.Enum, v) {
						bad("context field %s narrows on %s=%q, which is not in its enum", f.Name, n.RuleField, v)
					}
				}
			}
		}
	}
	return errors.Join(errs...)
}

// eachField calls fn for every field below t that has a nonnull tag. path
// is the dotted JSON path from t.
func eachField(t *Type, path string, fn func(path string, f Field)) {
	if t == nil {
		return
	}
	eachField(t.Elem, path, fn)
	for _, f := range t.Fields {
		p := f.Name
		if path != "" {
			p = path + "." + f.Name
		}
		if f.NonNullWhen != nil {
			fn(p, f)
		}
		eachField(f.Type, p, fn)
	}
}

func ruleField(rule *Type, name string) (Field, bool) {
	if rule == nil || rule.Kind != TypeObject {
		return Field{}, false
	}
	for _, f := range rule.Fields {
		if f.Name == name {
			return f, true
		}
	}
	return Field{}, false
}

// nullable reports whether t encodes as null for some value.
func nullable(t *Type) bool {
	if t == nil {
		return true
	}
	switch t.Kind {
	case TypePointer, TypeSlice, TypeMap, TypeUnknown:
		return true
	}
	return false
}

// narrowing returns the rule field m's context narrows on and the context
// fields that carry a nonnull tag, or no fields if there are none. It assumes m
// passed validate.
func narrowing(m MiddlewareSchema) (Field, []Field) {
	if m.Context == nil || m.Context.Kind != TypeObject {
		return Field{}, nil
	}
	var fields []Field
	for _, f := range m.Context.Fields {
		if f.NonNullWhen != nil {
			fields = append(fields, f)
		}
	}
	if len(fields) == 0 {
		return Field{}, nil
	}
	rf, _ := ruleField(m.Rule, fields[0].NonNullWhen.RuleField)
	return rf, fields
}
