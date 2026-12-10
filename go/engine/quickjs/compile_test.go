//go:build cgo

package quickjs

import (
	"context"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"testing"

	"github.com/lunarhue/gosolid/go/gosolid"
)

// largeBundle stands in for the unminified dev ssr.js of a large app: one
// function of 100,000 statements that parses in more than the 32 MiB
// default engine limit, while its bytecode loads in about 8 MiB. __render
// allocates an ArrayBuffer of the size the URL names, as in /alloc/1024.
var largeBundle = sync.OnceValue(func() []byte {
	var b strings.Builder
	b.WriteString("function messages(p) {\n  let s = 0;\n")
	for i := range 100_000 {
		fmt.Fprintf(&b, "  if (p === %d) s += p * %d + %d;\n", i, i, i)
	}
	b.WriteString(`  return s;
}
globalThis.__render = (req) => {
  try {
    new ArrayBuffer(Number(req.url.slice("/alloc/".length)));
    __hostWrite("ok");
    __hostDone();
  } catch (e) {
    __hostDone(e);
  }
};
`)
	return []byte(b.String())
})

// recordCompileLimit makes newCompiler note the memory limit of each
// engine it makes, for the rest of the test.
func recordCompileLimit(t *testing.T) *[]uint64 {
	t.Helper()
	var limits []uint64
	prev := newCompiler
	newCompiler = func(cfg engineConfig) (*engine, error) {
		limits = append(limits, cfg.memoryLimit)
		return prev(cfg)
	}
	t.Cleanup(func() { newCompiler = prev })
	return &limits
}

func renderAlloc(rt *Runtime, n int) (string, error) {
	url := fmt.Sprintf("/alloc/%d", n)
	req := gosolid.RenderRequest{URL: url, Views: []gosolid.ViewRequest{{Name: gosolid.DefaultView, Path: url}}}
	noData := func(context.Context, int, string) (any, error) { return nil, nil }
	var out strings.Builder
	err := rt.Render(context.Background(), req, noData, &out)
	return out.String(), err
}

func TestCompileLargeBundle(t *testing.T) {
	// The bundle must still be too big for a default engine, or this test
	// proves nothing.
	e := mustEngine(t, engineConfig{})
	if _, err := e.compile(string(largeBundle()), "ssr.js"); err == nil || !strings.Contains(err.Error(), "out of memory") {
		t.Fatalf("compile in a default engine: err = %v, want out of memory", err)
	}

	code, err := Compile(largeBundle())
	if err != nil {
		t.Fatalf("Compile: %v", err)
	}
	rt, err := New(Config{Bytecode: code, PoolSize: 1, Logger: slog.New(slog.DiscardHandler)})
	if err != nil {
		t.Fatalf("New from Compile's bytecode: %v", err)
	}
	t.Cleanup(func() { _ = rt.Close() })
	if got, err := renderAlloc(rt, 1<<10); err != nil || got != "ok" {
		t.Errorf("render = %q, %v", got, err)
	}
}

// New compiles with headroom, but render engines keep the configured
// limit, so a render can't use the compile engine's 256 MiB.
func TestNewLargeBundleKeepsRenderLimit(t *testing.T) {
	for _, limit := range []uint64{0, 48 << 20} {
		t.Run(fmt.Sprintf("limit=%d", limit), func(t *testing.T) {
			rt, err := New(Config{
				Bundle:   largeBundle(),
				PoolSize: 1,
				Logger:   slog.New(slog.DiscardHandler),
				Limits:   Limits{MemoryLimitBytes: limit},
			})
			if err != nil {
				t.Fatalf("New: %v", err)
			}
			t.Cleanup(func() { _ = rt.Close() })
			if got, err := renderAlloc(rt, 1<<20); err != nil || got != "ok" {
				t.Errorf("1 MiB render = %q, %v", got, err)
			}
			if _, err := renderAlloc(rt, 64<<20); err == nil || !strings.Contains(err.Error(), "out of memory") {
				t.Errorf("64 MiB render: err = %v, want out of memory", err)
			}
		})
	}
}

func TestCompileMemoryLimit(t *testing.T) {
	bundle := []byte("globalThis.__render = () => __hostDone();")
	tests := []struct {
		name   string
		useNew bool // New with Limits.MemoryLimitBytes = limit, or else Compile
		limit  uint64
		want   uint64
	}{
		{name: "Compile", want: 256 << 20},
		{name: "New default limits", useNew: true, want: 256 << 20},
		{name: "New limit below the floor", useNew: true, limit: 16 << 20, want: 256 << 20},
		{name: "New limit at the floor", useNew: true, limit: 256 << 20, want: 256 << 20},
		{name: "New limit above the floor", useNew: true, limit: 512 << 20, want: 512 << 20},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := recordCompileLimit(t)
			wantRender := tt.limit
			if !tt.useNew {
				if _, err := Compile(bundle); err != nil {
					t.Fatal(err)
				}
			} else {
				rt, err := New(Config{
					Bundle:   bundle,
					PoolSize: 1,
					Logger:   slog.New(slog.DiscardHandler),
					Limits:   Limits{MemoryLimitBytes: tt.limit},
				})
				if err != nil {
					t.Fatal(err)
				}
				t.Cleanup(func() { _ = rt.Close() })
				if wantRender == 0 {
					wantRender = DefaultLimits().MemoryLimitBytes
				}
				if rt.limits.MemoryLimitBytes != wantRender {
					t.Errorf("render engine limit = %d, want %d", rt.limits.MemoryLimitBytes, wantRender)
				}
			}
			if len(*got) != 1 || (*got)[0] != tt.want {
				t.Errorf("compile engine limits = %v, want [%d]", *got, tt.want)
			}
		})
	}

	// Bytecode skips compiling.
	got := recordCompileLimit(t)
	code, err := Compile(bundle)
	if err != nil {
		t.Fatal(err)
	}
	*got = nil
	rt, err := New(Config{Bytecode: code, PoolSize: 1, Logger: slog.New(slog.DiscardHandler)})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = rt.Close() })
	if len(*got) != 0 {
		t.Errorf("New from Bytecode made compile engines with limits %v", *got)
	}
}
