package quickjs_test

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"sync"
	"testing"

	"github.com/lunarhue/solidgo/go/engine/quickjs"
	"github.com/lunarhue/solidgo/go/solidgo"
)

var page = solidgo.RenderRequest{URL: "/", Views: []solidgo.ViewRequest{{Name: solidgo.DefaultView, Path: "/"}}}

func noLoader(context.Context, string, json.RawMessage) (any, error) { return nil, nil }

func TestNew(t *testing.T) {
	if _, err := quickjs.New(nil); err == nil {
		t.Error("empty bundle: want error")
	}
	rt, err := quickjs.New([]byte("globalThis.x = 1"), quickjs.WithPoolSize(3))
	if err != nil {
		t.Fatal(err)
	}
	if rt.PoolSize() != 3 {
		t.Errorf("PoolSize = %d", rt.PoolSize())
	}
	rt, err = quickjs.New([]byte("x"), quickjs.WithPoolSize(0))
	if err != nil {
		t.Fatal(err)
	}
	if rt.PoolSize() < 1 {
		t.Errorf("PoolSize = %d, want the GOMAXPROCS default", rt.PoolSize())
	}
	if quickjs.EngineVersion == "" {
		t.Error("EngineVersion is empty")
	}
}

func TestRender(t *testing.T) {
	rt, err := quickjs.New([]byte("x"))
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	if err := rt.Render(ctx, page, noLoader, io.Discard); !errors.Is(err, quickjs.ErrNotImplemented) {
		t.Errorf("Render = %v, want ErrNotImplemented", err)
	}
	if err := rt.Render(ctx, solidgo.RenderRequest{URL: "/"}, noLoader, io.Discard); err == nil || errors.Is(err, quickjs.ErrNotImplemented) {
		t.Errorf("no views: err = %v", err)
	}
	if err := rt.Render(ctx, page, nil, io.Discard); err == nil {
		t.Error("nil loader: want error")
	}
	if err := rt.Render(ctx, page, noLoader, nil); err == nil {
		t.Error("nil writer: want error")
	}

	canceled, cancel := context.WithCancel(ctx)
	cancel()
	if err := rt.Render(canceled, page, noLoader, io.Discard); !errors.Is(err, context.Canceled) {
		t.Errorf("canceled ctx: err = %v", err)
	}
}

func TestClose(t *testing.T) {
	rt, err := quickjs.New([]byte("x"))
	if err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	for range 8 {
		wg.Go(func() {
			_ = rt.Render(context.Background(), page, noLoader, io.Discard)
			_ = rt.Close()
		})
	}
	wg.Wait()
	if err := rt.Close(); err != nil {
		t.Errorf("second Close = %v", err)
	}
	if err := rt.Render(context.Background(), page, noLoader, io.Discard); !errors.Is(err, quickjs.ErrClosed) {
		t.Errorf("Render after Close = %v", err)
	}
}
