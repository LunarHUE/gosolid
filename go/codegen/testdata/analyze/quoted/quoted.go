// Package quoted registers endpoints that use json.Number and the string
// option of json tags.
package quoted

import (
	"context"
	"encoding/json"
	"net/http"

	"github.com/lunarhue/gosolid/go/gosolid"
)

type Count int64

type CountPtr *int64

// Raw's MarshalJSON ignores the string option.
type Raw int

func (Raw) MarshalJSON() ([]byte, error) { return []byte("[1]"), nil }

type Quoted struct {
	Int      *int64            `json:"int,string"`
	Bool     *bool             `json:"bool,string"`
	Float    *float64          `json:"float,string"`
	Text     *string           `json:"text,string"`
	Named    *Count            `json:"named,string"`
	Omit     *int64            `json:"omit,omitempty,string"`
	Value    int64             `json:"value,string"`
	NamedPtr CountPtr          `json:"namedPtr,string"`
	Double   **int64           `json:"double,string"`
	Slice    []int64           `json:"slice,string"`
	Map      map[string]*int64 `json:"map,string"`
	Raw      Raw               `json:"raw,string"`
	RawPtr   *Raw              `json:"rawPtr,string"`
}

type MyNumber json.Number

type Numbers struct {
	Value     json.Number            `json:"value"`
	Ptr       *json.Number           `json:"ptr"`
	List      []json.Number          `json:"list"`
	Map       map[string]json.Number `json:"map"`
	Quoted    json.Number            `json:"quoted,string"`
	QuotedPtr *json.Number           `json:"quotedPtr,string"`
	// MyNumber is a plain string to encoding/json.
	Mine MyNumber `json:"mine"`
}

type Rule struct {
	Mode string `json:"mode" gosolid:"enum=on|off"`
}

type Context struct {
	Total *int64 `json:"total,string" gosolid:"nonnull=mode:on"`
}

func ptr[T any](v T) *T { return &v }

// Samples holds values of each loader's output.
var Samples = map[string][]any{
	"quoted": {Quoted{}, Quoted{
		Int: ptr(int64(42)), Bool: ptr(true), Float: ptr(1.5), Text: ptr("a"), Named: ptr(Count(1)),
		Omit: ptr(int64(2)), NamedPtr: ptr(int64(3)), Double: ptr(ptr(int64(4))),
		Slice: []int64{5}, Map: map[string]*int64{"a": ptr(int64(6)), "b": nil}, RawPtr: ptr(Raw(1)),
	}},
	"numbers": {Numbers{}, Numbers{
		Value: "12.5", Ptr: ptr(json.Number("1")), List: []json.Number{"2"}, Map: map[string]json.Number{"a": "3"},
		Quoted: "4", QuotedPtr: ptr(json.Number("5")), Mine: "six",
	}},
}

func Register(app *gosolid.App) {
	app.Handle("quoted", gosolid.NewLoader(func(_ context.Context, in Quoted) (Quoted, error) { return in, nil }))
	app.Handle("numbers", gosolid.NewLoader(func(_ context.Context, in Numbers) (Numbers, error) { return in, nil }))
	app.Use("total", gosolid.NewMiddleware(func(context.Context, *http.Request, Rule) (string, Context, error) {
		return "", Context{}, nil
	}))
}
