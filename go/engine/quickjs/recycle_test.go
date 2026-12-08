//go:build cgo

package quickjs

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"strings"
	"testing"
	"time"

	"github.com/lunarhue/gosolid/go/gosolid"
)

// A reset that never returns hits the render timeout, and the engine is
// destroyed instead of holding its pool slot forever.
func TestResetTimeoutDiscardsEngine(t *testing.T) {
	const bundle = `
globalThis.__render = () => { __hostWrite("ok"); __hostDone(); };
globalThis.__hangReset = () => { for (;;) {} };
`
	r, err := New(Config{
		Bundle:   []byte(bundle),
		PoolSize: 1,
		Logger:   slog.New(slog.DiscardHandler),
		Limits:   Limits{RenderTimeout: 100 * time.Millisecond, PoolAcquireTimeout: 500 * time.Millisecond},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = r.Close() }()
	req := gosolid.RenderRequest{URL: "/", Views: []gosolid.ViewRequest{{Name: gosolid.DefaultView, Path: "/"}}}

	r.reset = "__hangReset"
	start := time.Now()
	err = r.Render(context.Background(), req, nopLoader, io.Discard)
	if !errors.Is(err, ErrRenderTimeout) {
		t.Fatalf("err = %v, want ErrRenderTimeout", err)
	}
	if el := time.Since(start); el > time.Second {
		t.Errorf("reset ran %v past a 100ms timeout", el)
	}

	r.reset = "__hostReset"
	if err := r.Render(context.Background(), req, nopLoader, io.Discard); err != nil {
		t.Fatalf("render after the hung reset: %v", err)
	}
}

// Timers from setInterval and AbortSignal.timeout started in render A must be
// dropped on recycle and never fire during render B on the same pooled worker.
func TestRecycleDropsWebTimersAndSignals(t *testing.T) {
	const bundle = `
let leaked = 0;
globalThis.__render = (req) => {
  if (req.url === "/a") {
    setInterval(() => { leaked++; }, 5);
    const sig = AbortSignal.timeout(15);
    sig.addEventListener("abort", () => { leaked++; });
    __hostWrite("a");
    __hostDone();
    return;
  }
  setTimeout(() => {
    __hostWrite("leaked=" + leaked);
    __hostDone();
  }, 60);
};
`
	r, err := New(Config{
		Bundle:   []byte(bundle),
		PoolSize: 1,
		Logger:   slog.New(slog.DiscardHandler),
	})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = r.Close() }()

	reqA := gosolid.RenderRequest{URL: "/a", Views: []gosolid.ViewRequest{{Name: gosolid.DefaultView, Path: "/a"}}}
	if err := r.Render(context.Background(), reqA, nopLoader, io.Discard); err != nil {
		t.Fatalf("render A: %v", err)
	}
	var out strings.Builder
	reqB := gosolid.RenderRequest{URL: "/b", Views: []gosolid.ViewRequest{{Name: gosolid.DefaultView, Path: "/b"}}}
	if err := r.Render(context.Background(), reqB, nopLoader, &out); err != nil {
		t.Fatalf("render B: %v", err)
	}
	if out.String() != "leaked=0" {
		t.Errorf("render B = %q, want leaked=0", out.String())
	}
}

func nopLoader(context.Context, int, string) (any, error) { return nil, nil }
