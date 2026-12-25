// Package tagnames registers a loader whose json tags hold names that
// encoding/json rejects.
package tagnames

import (
	"context"

	"github.com/lunarhue/gosolid/go/gosolid"
)

type Base struct {
	ID string `json:"id"`
}

type Names struct {
	Base      `json:"it's"`
	Bad       string `json:"it's"`
	Quote     string "json:\"a\\\"b\""
	Back      string "json:\"a\\\\b\""
	Newline   string "json:\"a\\nb\""
	Nul       string "json:\"a\\x00b\""
	Separator string "json:\"a\\u2028b\""
	Invalid   string "json:\"a\\xffb\""
	Backtick  string "json:\"a`b\""
	Euro      string `json:"price_€"`
	Emoji     string `json:"🙂"`
	Dot       string `json:"a·b"`
	// The options of a rejected name still apply.
	Options int    `json:"it's,omitempty,string"`
	Dash    string `json:"-,"`
	Kebab   string `json:"ok-name"`
	Accent  string `json:"é"`
	Punct   string `json:"a.b/c$d"`
	At      string `json:"@id"`
	Comment string `json:"*/"`
	Space   string `json:"a b"`
}

// Samples holds values of each loader's output.
var Samples = map[string][]any{
	"names": {Names{}, Names{Options: 1}},
}

func Register(app *gosolid.App) {
	app.Handle("names", gosolid.NewLoader(func(_ context.Context, in Names) (Names, error) { return in, nil }))
}
