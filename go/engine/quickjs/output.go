//go:build cgo

package quickjs

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"sync"
	"time"
)

// output writes a render's chunks to the response on a goroutine of its
// own, so JS never waits on the client inside a cgo call and a slow reader
// can't hold an engine. The queue never blocks: [Limits.MaxOutputBytes]
// already caps what one render can put in it.
type output struct {
	mu     sync.Mutex
	chunks []string
	closed bool
	err    error

	wake chan struct{}
	done chan struct{}
}

// startOutput starts copying to out. Each write gets a deadline of
// timeout from when it starts, when out supports write deadlines; see
// writeDeadline. The copy stops early when ctx ends.
func startOutput(ctx context.Context, out io.Writer, timeout time.Duration) *output {
	o := &output{wake: make(chan struct{}, 1), done: make(chan struct{})}
	go o.copy(ctx, out, timeout)
	return o
}

// push queues chunk. Once a write has failed it returns that error and
// drops the chunk.
func (o *output) push(chunk string) error {
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.err != nil {
		return o.err
	}
	o.chunks = append(o.chunks, chunk)
	o.signal()
	return nil
}

// close says no more chunks are coming. It doesn't wait.
func (o *output) close() {
	o.mu.Lock()
	o.closed = true
	o.mu.Unlock()
	o.signal()
}

// finish closes the queue, waits until every queued chunk is written or a
// write fails, and returns the first write error.
func (o *output) finish() error {
	o.close()
	<-o.done
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.err
}

func (o *output) signal() {
	select {
	case o.wake <- struct{}{}:
	default:
	}
}

func (o *output) fail(err error) {
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.err == nil {
		o.err = err
	}
	o.chunks = nil
}

func (o *output) copy(ctx context.Context, out io.Writer, timeout time.Duration) {
	defer close(o.done)
	flusher, _ := out.(http.Flusher)
	setDeadline := writeDeadline(out)
	armed := false
	defer func() {
		if p := recover(); p != nil {
			o.fail(fmt.Errorf("response writer panicked: %v", p))
		}
		// Clear the deadline, or it would still be set for whatever the
		// handler writes next, and on a keep-alive connection for the next
		// response when the server has no WriteTimeout to reset it.
		if armed {
			_ = setDeadline(time.Time{})
		}
	}()
	for {
		o.mu.Lock()
		batch, closed := o.chunks, o.closed
		o.chunks = nil
		o.mu.Unlock()
		for _, chunk := range batch {
			if setDeadline != nil {
				err := setDeadline(time.Now().Add(timeout))
				switch {
				case err == nil:
					armed = true
				case errors.Is(err, http.ErrNotSupported):
					setDeadline = nil
				}
				// Any other error comes from a connection that is already
				// gone, and the write below fails too.
			}
			if _, err := io.WriteString(out, chunk); err != nil {
				o.fail(err)
				return
			}
			if flusher != nil {
				flusher.Flush()
			}
		}
		if len(batch) > 0 {
			continue
		}
		if closed {
			return
		}
		select {
		case <-o.wake:
		case <-ctx.Done():
			o.fail(ctx.Err())
			return
		}
	}
}

// writeDeadline returns the function that sets out's write deadline, or
// nil when out has none: an [http.ResponseWriter] through
// [http.ResponseController], or any writer with a SetWriteDeadline method,
// such as the one gosolid passes.
func writeDeadline(out io.Writer) func(time.Time) error {
	switch o := out.(type) {
	case http.ResponseWriter:
		return http.NewResponseController(o).SetWriteDeadline
	case interface{ SetWriteDeadline(time.Time) error }:
		return o.SetWriteDeadline
	}
	return nil
}
