package quickjs

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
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

func nopLoader(context.Context, string, json.RawMessage) (any, error) { return nil, nil }
