//go:build cgo

package quickjs_test

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"testing"

	"github.com/lunarhue/gosolid/go/engine/quickjs"
	"github.com/lunarhue/gosolid/go/gosolid"
)

type requestIDKey struct{}

// ctxRecord is what ctxHandler saw for one log record.
type ctxRecord struct {
	msg, message string
	requestID    any
}

// ctxHandler records each log record with the request ID from the context
// the logger was given, the way a tracing handler reads span IDs.
type ctxHandler struct {
	mu      sync.Mutex
	records []ctxRecord
}

func (h *ctxHandler) Enabled(context.Context, slog.Level) bool { return true }

func (h *ctxHandler) Handle(ctx context.Context, r slog.Record) error {
	rec := ctxRecord{msg: r.Message, requestID: ctx.Value(requestIDKey{})}
	r.Attrs(func(a slog.Attr) bool {
		if a.Key == "message" {
			rec.message = a.Value.String()
		}
		return true
	})
	h.mu.Lock()
	h.records = append(h.records, rec)
	h.mu.Unlock()
	return nil
}

func (h *ctxHandler) WithAttrs([]slog.Attr) slog.Handler { return h }
func (h *ctxHandler) WithGroup(string) slog.Handler      { return h }

func (h *ctxHandler) find(t *testing.T, msg, message string) ctxRecord {
	t.Helper()
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, r := range h.records {
		if r.msg == msg && strings.HasPrefix(r.message, message) {
			return r
		}
	}
	t.Fatalf("no %q record with message %q in %+v", msg, message, h.records)
	return ctxRecord{}
}

func TestConsoleLogsWithRenderContext(t *testing.T) {
	h := &ctxHandler{}
	rt := newRuntime(t, quickjs.Config{
		Logger:   slog.New(h),
		PoolSize: 1,
		Bundle: []byte(`
			console.log("at boot");
			globalThis.__render = () => {
				console.log("in render");
				console.warn("warned");
				console.trace("traced");
				__goFetch(0, "broken").catch(() => {}).then(() => {
					console.error("after fetch");
					__hostDone();
				});
			};
		`),
	})
	loader := func(context.Context, int, string) (any, error) { return nil, errors.New("database down") }
	ctx := context.WithValue(context.Background(), requestIDKey{}, "req-42")
	if err := rt.Render(ctx, req("/"), loader, &strings.Builder{}); err != nil {
		t.Fatal(err)
	}

	if got := h.find(t, "js console", "at boot").requestID; got != nil {
		t.Errorf("module-scope console.log context carried request ID %v, want none", got)
	}
	for _, message := range []string{"in render", "warned", "traced", "after fetch"} {
		if got := h.find(t, "js console", message).requestID; got != "req-42" {
			t.Errorf("console call %q: request ID = %v, want req-42", message, got)
		}
	}
	if got := h.find(t, "quickjs: loader failed", "").requestID; got != "req-42" {
		t.Errorf("loader failure log: request ID = %v, want req-42", got)
	}
}

// A redirect is the loader's answer, so it isn't logged as a failure.
func TestLoaderRedirectIsNotLogged(t *testing.T) {
	h := &ctxHandler{}
	rt := newRuntime(t, quickjs.Config{Logger: slog.New(h)})
	got := render(t, rt, "/loader-error", func(context.Context, int, string) (any, error) {
		return nil, fmt.Errorf("signed out: %w", gosolid.Redirect("/login"))
	})
	if got != "fail=loader_failed/loader_failed" {
		t.Errorf("got %q", got)
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, r := range h.records {
		if r.msg == "quickjs: loader failed" {
			t.Errorf("logged %+v", r)
		}
	}
}
