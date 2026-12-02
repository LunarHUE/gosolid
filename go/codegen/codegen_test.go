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

	"github.com/lunarhue/gosolid/go/codegen"
	"github.com/lunarhue/gosolid/go/gosolid"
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
	Session string `json:"session" gosolid:"enum=required|optional|admin"`
}

type AuthCtx struct {
	Viewer *Viewer  `json:"viewer" gosolid:"nonnull=session:required|admin"`
	Roles  []string `json:"roles,omitempty" gosolid:"nonnull=session:admin"`
}

type TenantRule struct {
	Required bool `json:"required"`
}

type TenantCtx struct {
	Slug string `json:"slug"`
}

// AuditRule says what to record for a route.
type AuditRule struct {
	Action string `json:"action"`
}

func testApp() *gosolid.App {
	app, err := gosolid.New()
	if err != nil {
		panic(err)
	}
	app.Handle("machine.get", gosolid.NewLoader(func(context.Context, MachineInput) (Machine, error) {
		return Machine{internal: "x"}, nil
	}))
	app.Handle("fleet.ids", gosolid.NewLoaderNoInput(func(context.Context) ([]string, error) { return nil, nil }))
	app.Handle("graphql", gosolid.NewCapability(func(context.Context, struct {
		Query     string         `json:"query"`
		Variables map[string]any `json:"variables,omitempty"`
	}) (json.RawMessage, error) {
		return nil, nil
	}))
	// The server value is never reflected, so a channel in it is fine.
	app.Use("auth", gosolid.NewMiddleware(func(context.Context, *http.Request, AuthRule) (chan struct{}, AuthCtx, error) {
		return nil, AuthCtx{}, nil
	}))
	app.Use("tenant", gosolid.NewMiddleware(func(context.Context, *http.Request, TenantRule) (TenantCtx, TenantCtx, error) {
		return TenantCtx{}, TenantCtx{}, nil
	}))
	app.Use("audit", gosolid.NewMiddleware(func(context.Context, *http.Request, AuditRule) (string, gosolid.NoClient, error) {
		return "", gosolid.NoClient{}, nil
	}))
	return app
}

func TestGenerateGolden(t *testing.T) {
	got, err := codegen.Generate(testApp())
	if err != nil {
		t.Fatal(err)
	}
	checkGolden(t, filepath.Join("testdata", "capabilities.gen.ts"), got)
}

// checkGolden compares got with the golden file, or rewrites the file
// under -update.
func checkGolden(t *testing.T, golden string, got []byte) {
	t.Helper()
	if *update {
		if _, err := codegen.WriteFileIfChanged(golden, got); err != nil {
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
	app, err := gosolid.New()
	if err != nil {
		t.Fatal(err)
	}
	got, err := codegen.Generate(app)
	if err != nil {
		t.Fatal(err)
	}
	want := codegen.Header + "\n" +
		"export interface GosolidCapabilities {\n}\n\n" +
		"export interface GosolidMiddleware {\n}\n\n" +
		"declare module \"@lunarhue/gosolid\" {\n" +
		"  interface ServerCapabilities extends GosolidCapabilities {}\n" +
		"  interface ServerMiddleware extends GosolidMiddleware {}\n" +
		"}\n"
	if strings.Contains(string(got), "oxlint") || strings.Contains(string(got), "eslint") {
		t.Errorf("generated code carries lint directives:\n%s", got)
	}
	if string(got) != want {
		t.Errorf("got\n%s\nwant\n%s", got, want)
	}
}

// fakeRegistry lets tests hand codegen types no real loader would use.
type fakeRegistry struct {
	caps []gosolid.CapabilityInfo
	mws  []gosolid.MiddlewareInfo
}

func (f fakeRegistry) Capabilities() []gosolid.CapabilityInfo { return f.caps }
func (f fakeRegistry) Middlewares() []gosolid.MiddlewareInfo  { return f.mws }

func TestGenerateRejectsUnencodable(t *testing.T) {
	bad := []reflect.Type{
		reflect.TypeFor[chan int](),
		reflect.TypeFor[func()](),
		reflect.TypeFor[map[[2]int]string](),
		reflect.TypeFor[struct{ C complex128 }](),
	}
	for _, typ := range bad {
		t.Run(typ.String(), func(t *testing.T) {
			reg := fakeRegistry{caps: []gosolid.CapabilityInfo{{Name: "x", Kind: gosolid.KindLoader, Input: typ, Output: typ}}}
			if _, err := codegen.Generate(reg); err == nil {
				t.Error("want error")
			}
			reg = fakeRegistry{mws: []gosolid.MiddlewareInfo{{Name: "m", Rule: typ, Client: typ}}}
			if _, err := codegen.Generate(reg); err == nil {
				t.Error("want error for middleware")
			}
		})
	}
}

func TestGenerateNilTypes(t *testing.T) {
	reg := fakeRegistry{caps: []gosolid.CapabilityInfo{{Name: "x", Kind: gosolid.KindLoader}}}
	got, err := codegen.Generate(reg)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(got), "input: unknown;") {
		t.Errorf("got %s", got)
	}
}
