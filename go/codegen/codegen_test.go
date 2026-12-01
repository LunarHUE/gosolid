package codegen_test

import (
	"bytes"
	"context"
	"encoding/json"
	"flag"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/lunarhue/solidgo/go/codegen"
	"github.com/lunarhue/solidgo/go/solidgo"
)

var update = flag.Bool("update", false, "rewrite golden files")

type Base struct {
	CreatedAt time.Time `json:"createdAt"`
	Hidden    string    `json:"-"`
}

type Machine struct {
	Base
	ID       string            `json:"id"`
	Hostname string            `json:"hostname"`
	Online   bool              `json:"online"`
	Load     float64           `json:"load,omitempty"`
	Count    int64             `json:"count,string"`
	Tags     []string          `json:"tags"`
	Labels   map[string]string `json:"labels"`
	Owner    *Viewer           `json:"owner"`
	Raw      json.RawMessage   `json:"raw"`
	Blob     []byte            `json:"blob"`
	Addr     net.IP            `json:"addr"`
	Children []Machine         `json:"children"`
	Grid     [2][]int          `json:"grid"`
	Odd      string            `json:"odd-name"`
	NoTag    string
	internal string
}

type MachineInput struct {
	ID string `json:"id"`
}

type Viewer struct {
	Email string `json:"email"`
}

type AuthRule struct {
	Session string `json:"session"`
}

type AuthCtx struct {
	Viewer *Viewer `json:"viewer"`
}

func testApp() *solidgo.App {
	app := solidgo.New(nil)
	app.Handle("machine.get", solidgo.NewLoader(func(context.Context, MachineInput) (Machine, error) {
		return Machine{internal: "x"}, nil
	}))
	app.Handle("fleet.ids", solidgo.NewLoaderNoInput(func(context.Context) ([]string, error) { return nil, nil }))
	app.Handle("graphql", solidgo.NewCapability(func(context.Context, struct {
		Query     string         `json:"query"`
		Variables map[string]any `json:"variables,omitempty"`
	}) (json.RawMessage, error) {
		return nil, nil
	}))
	app.Use("auth", solidgo.NewMiddleware(func(context.Context, *http.Request, AuthRule) (AuthCtx, error) {
		return AuthCtx{}, nil
	}))
	return app
}

func TestGenerateGolden(t *testing.T) {
	got, err := codegen.Generate(testApp())
	if err != nil {
		t.Fatal(err)
	}
	golden := filepath.Join("testdata", "capabilities.gen.ts")
	if *update {
		if err := os.WriteFile(golden, got, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	want, err := os.ReadFile(golden)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got, want) {
		t.Errorf("output differs from %s (run go test -update):\n%s", golden, got)
	}
}

func TestGenerateStable(t *testing.T) {
	a, err := codegen.Generate(testApp())
	if err != nil {
		t.Fatal(err)
	}
	b, err := codegen.Generate(testApp())
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(a, b) {
		t.Error("two runs differ")
	}
}

func TestGenerateEmpty(t *testing.T) {
	got, err := codegen.Generate(solidgo.New(nil))
	if err != nil {
		t.Fatal(err)
	}
	want := codegen.Header + "\nexport interface ServerCapabilities {\n}\n\nexport interface ServerMiddleware {\n}\n"
	if string(got) != want {
		t.Errorf("got %q", got)
	}
}

// fakeRegistry lets tests hand codegen types no real loader would use.
type fakeRegistry struct {
	caps []solidgo.CapabilityInfo
	mws  []solidgo.MiddlewareInfo
}

func (f fakeRegistry) Capabilities() []solidgo.CapabilityInfo { return f.caps }
func (f fakeRegistry) Middlewares() []solidgo.MiddlewareInfo  { return f.mws }

func TestGenerateRejectsUnencodable(t *testing.T) {
	bad := []reflect.Type{
		reflect.TypeFor[chan int](),
		reflect.TypeFor[func()](),
		reflect.TypeFor[map[[2]int]string](),
		reflect.TypeFor[struct{ C complex128 }](),
	}
	for _, typ := range bad {
		t.Run(typ.String(), func(t *testing.T) {
			reg := fakeRegistry{caps: []solidgo.CapabilityInfo{{Name: "x", Kind: solidgo.KindLoader, Input: typ, Output: typ}}}
			if _, err := codegen.Generate(reg); err == nil {
				t.Error("want error")
			}
			reg = fakeRegistry{mws: []solidgo.MiddlewareInfo{{Name: "m", Rule: typ, Context: typ}}}
			if _, err := codegen.Generate(reg); err == nil {
				t.Error("want error for middleware")
			}
		})
	}
}

func TestGenerateNilTypes(t *testing.T) {
	reg := fakeRegistry{caps: []solidgo.CapabilityInfo{{Name: "x", Kind: solidgo.KindLoader}}}
	got, err := codegen.Generate(reg)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(got), "input: unknown;") {
		t.Errorf("got %s", got)
	}
}
