//go:build cgo

package quickjs

import (
	"context"
	"io"
	"log/slog"
	"testing"
	"time"
)

// lateCtx is a context that has timed out before the contexts made from it
// hear of it, as they do for a moment after every deadline.
type lateCtx struct {
	context.Context
	done chan struct{}
}

func (c lateCtx) Done() <-chan struct{} { return c.done }
func (c lateCtx) Err() error {
	select {
	case <-c.done:
		return context.DeadlineExceeded
	default:
		return nil
	}
}

// The end of a render that timed out doesn't cancel its loaders before the
// deadline reaches them, or they would report a cancellation.
func TestTimeoutReachesLoadersAsDeadline(t *testing.T) {
	code, err := Compile([]byte(`globalThis.__render = () => { __goFetch(0, "slow"); };`))
	if err != nil {
		t.Fatal(err)
	}
	r := &Runtime{code: code, log: slog.New(slog.DiscardHandler), limits: DefaultLimits(), reset: "__hostReset"}
	for range 20 {
		w, err := r.boot()
		if err != nil {
			t.Fatal(err)
		}
		ctx := lateCtx{t.Context(), make(chan struct{})}
		got := make(chan error, 1)
		data := func(lctx context.Context, _ int, _ string) (any, error) {
			<-lctx.Done()
			got <- lctx.Err()
			return nil, lctx.Err()
		}
		out := startOutput(t.Context(), io.Discard, time.Second)
		st := newRenderState(ctx, data, out, r.log, r.limits)
		time.AfterFunc(time.Millisecond, func() { close(ctx.done) })
		_ = w.render(ctx, []byte("[{}]"), st)
		if err := <-got; err != context.DeadlineExceeded { //nolint:errorlint // The exact value of Err.
			t.Errorf("loader saw %v, want DeadlineExceeded", err)
		}
		_ = out.finish()
		w.e.close()
	}
}
