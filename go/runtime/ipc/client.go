package ipc

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"sync"
	"sync/atomic"
	"time"

	"github.com/lunarhue/gosolid/go/gosolid"
)

// Errors the Client returns.
var (
	// ErrClosed means Render or Ping ran after Close.
	ErrClosed = errors.New("ipc: client closed")
	// ErrBusy means every connection stayed in use for
	// [ClientConfig.AcquireTimeout]. It has a Busy() bool method that
	// returns true, so a [gosolid.App] answers 503 Service Unavailable
	// with a Retry-After header.
	ErrBusy error = busyError{}
	// ErrRenderTimeout means the render ran past
	// [ClientConfig.RenderTimeout]. It matches context.DeadlineExceeded
	// with errors.Is.
	ErrRenderTimeout = fmt.Errorf("ipc: render timed out: %w", context.DeadlineExceeded)
	// ErrFetchLimit means the worker asked for data more than
	// [ClientConfig.MaxFetchesPerRender] times in one render.
	ErrFetchLimit = errors.New("ipc: worker fetch limit exceeded")
)

type busyError struct{}

func (busyError) Error() string { return "ipc: all worker connections busy" }

// Busy reports that the client had no free connection.
func (busyError) Busy() bool { return true }

// ClientConfig configures a [Client]. Set Socket or Dial. Zero durations
// and sizes take the defaults their fields name.
type ClientConfig struct {
	// Socket is the path of the worker's Unix socket.
	Socket string
	// Dial opens a connection to the worker, in place of dialing Socket.
	Dial func(ctx context.Context) (net.Conn, error)
	// MaxConns caps how many connections, and so renders, are open at
	// once. Defaults to 64. Set it near the worker's engine pool size: a
	// render past the pool waits for an engine in the worker and may come
	// back busy.
	MaxConns int
	// MaxIdleConns caps how many open connections wait in the pool between
	// renders. Defaults to MaxConns.
	MaxIdleConns int
	// AcquireTimeout bounds how long Render waits for a connection when
	// MaxConns are in use. Past it Render returns [ErrBusy]. Defaults to
	// one second.
	AcquireTimeout time.Duration
	// DialTimeout bounds dialing the worker and the hello exchange.
	// Defaults to one second.
	DialTimeout time.Duration
	// RenderTimeout bounds one render from the client's side, loaders
	// included. Past it Render closes the connection, which cancels the
	// render in the worker, and returns [ErrRenderTimeout]. Defaults to
	// ten seconds. Keep it above the worker runtime's own render timeout,
	// so the worker's error, which says what ran long, arrives first.
	RenderTimeout time.Duration
	// WriteTimeout bounds each frame written to the worker and each chunk
	// written to the response, when the response writer supports write
	// deadlines. Defaults to five seconds.
	WriteTimeout time.Duration
	// MaxFrameBytes caps the payload of a frame the worker may send.
	// Defaults to [DefaultMaxFrameBytes].
	MaxFrameBytes int
	// MaxFetchesPerRender caps how many data fetches one render may ask
	// for. Past it Render returns [ErrFetchLimit]. Defaults to 256, the
	// QuickJS engine's own default.
	MaxFetchesPerRender int
}

func (c ClientConfig) withDefaults() ClientConfig {
	if c.MaxConns <= 0 {
		c.MaxConns = 64
	}
	if c.MaxIdleConns <= 0 || c.MaxIdleConns > c.MaxConns {
		c.MaxIdleConns = c.MaxConns
	}
	if c.AcquireTimeout <= 0 {
		c.AcquireTimeout = time.Second
	}
	if c.DialTimeout <= 0 {
		c.DialTimeout = time.Second
	}
	if c.RenderTimeout <= 0 {
		c.RenderTimeout = 10 * time.Second
	}
	if c.WriteTimeout <= 0 {
		c.WriteTimeout = 5 * time.Second
	}
	c.MaxFrameBytes = frameLimit(c.MaxFrameBytes)
	if c.MaxFetchesPerRender <= 0 {
		c.MaxFetchesPerRender = 256
	}
	return c
}

// Client is a [gosolid.Runtime] that renders in a worker process over a
// Unix socket. It is safe for concurrent use. Each render holds one
// connection; connections go back to a pool after a render the worker
// finished, whether it succeeded or failed.
//
// A connection that breaks before the worker answers, such as a pooled
// one whose worker restarted, is retried once on a new connection. Nothing
// reached the response or the loaders by then, so the retry can't repeat
// anything. With systemd socket activation the socket stays open while
// the worker restarts, so renders in that window wait instead of failing.
type Client struct {
	cfg ClientConfig
	sem chan struct{} // one token per open connection

	mu     sync.Mutex
	idle   []*clientConn
	closed bool
}

var _ gosolid.Runtime = (*Client)(nil)

type clientConn struct {
	*wireConn
	seq uint32 // the last render's sequence number
}

// NewClient returns a Client for cfg. It doesn't dial: the first render
// does, so a worker may start after the app server.
func NewClient(cfg ClientConfig) (*Client, error) {
	if cfg.Socket == "" && cfg.Dial == nil {
		return nil, errors.New("ipc: ClientConfig needs a Socket or a Dial")
	}
	cfg = cfg.withDefaults()
	if cfg.Dial == nil {
		socket := cfg.Socket
		cfg.Dial = func(ctx context.Context) (net.Conn, error) {
			var d net.Dialer
			return d.DialContext(ctx, "unix", socket)
		}
	}
	return &Client{cfg: cfg, sem: make(chan struct{}, cfg.MaxConns)}, nil
}

// Render implements [gosolid.Runtime]. It sends req to the worker, writes
// each chunk the worker streams to out and flushes it, and runs data for
// every fetch the worker asks for, in a goroutine of its own, under a
// context that ends with the render.
//
// When ctx ends, or [ClientConfig.RenderTimeout] passes, Render closes the
// connection, which cancels the render in the worker, and returns at once.
// A render error from the worker comes back as a [RemoteError], wrapped,
// so errors.Is still finds context.DeadlineExceeded in a worker timeout.
func (c *Client) Render(ctx context.Context, req gosolid.RenderRequest, data gosolid.DataFunc, out io.Writer) error {
	if c.isClosed() {
		return ErrClosed
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if data == nil || out == nil {
		return errors.New("ipc: Render needs a DataFunc and a writer")
	}
	payload, err := json.Marshal(renderMsg{URL: req.URL, BuildID: req.BuildID, Nonce: req.Nonce, Views: req.Views, Contexts: req.Contexts, Routes: req.Routes, TrailingSlash: req.TrailingSlash})
	if err != nil {
		return fmt.Errorf("ipc: encode render request: %w", err)
	}
	if err := c.acquire(ctx); err != nil {
		return err
	}
	defer func() { <-c.sem }()

	rctx, cancel := context.WithTimeoutCause(ctx, c.cfg.RenderTimeout, ErrRenderTimeout)
	defer cancel()
	ow := newOutWriter(out, c.cfg.WriteTimeout)
	defer ow.clearDeadline()
	for attempt := 0; ; attempt++ {
		cc, err := c.conn(rctx, attempt > 0)
		if err != nil {
			return ctxErr(ctx, rctx, err)
		}
		started, reusable, err := c.renderOn(rctx, cc, payload, data, ow)
		if reusable {
			c.put(cc)
		} else {
			_ = cc.close()
		}
		if err == nil {
			return nil
		}
		if rctx.Err() != nil {
			return ctxErr(ctx, rctx, err)
		}
		if started || attempt > 0 || errors.Is(err, ErrFrameTooLarge) || errors.Is(err, ErrProtocol) {
			return err
		}
		// The connection broke before the worker answered. Try once on a
		// new one.
	}
}

// Ping checks that the worker is ready to render. It dials a new
// connection, completes the hello exchange and closes the connection. The
// worker logs nothing for it. A nil error means the worker answered with a
// matching protocol version; Ping doesn't render, so it doesn't check that
// a page works.
//
// The connection comes from outside the pool and doesn't count toward
// [ClientConfig.MaxConns], so Ping succeeds while every connection is busy
// rendering. [ClientConfig.DialTimeout] and ctx bound it. After
// [Client.Close] it returns [ErrClosed].
func (c *Client) Ping(ctx context.Context) error {
	if c.isClosed() {
		return ErrClosed
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	cc, err := c.dial(ctx)
	if err != nil {
		return ctxErr(ctx, ctx, err)
	}
	_ = cc.close()
	return nil
}

// ctxErr returns the error a render that ended with err reports: ctx's
// when the caller gave up, rctx's cause when the render timed out, err
// otherwise.
func ctxErr(ctx, rctx context.Context, err error) error {
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if rctx.Err() != nil {
		return context.Cause(rctx)
	}
	return err
}

// renderOn runs one render on cc. started says the worker answered with
// at least one frame; reusable says cc may serve the next render.
func (c *Client) renderOn(ctx context.Context, cc *clientConn, payload []byte, data gosolid.DataFunc, ow *outWriter) (started, reusable bool, err error) {
	cc.seq++
	seq := cc.seq
	if err := cc.write(frameRender, seq, payload); err != nil {
		// A frame too large for the worker never went out, so cc is fine.
		return false, errors.Is(err, ErrFrameTooLarge), fmt.Errorf("ipc: send render: %w", err)
	}
	// Closing the connection is how a render is canceled: the worker sees
	// its read fail, and the read below returns.
	stop := context.AfterFunc(ctx, func() { _ = cc.close() })
	fctx, fcancel := context.WithCancel(ctx)
	ended := new(atomic.Bool)
	defer func() {
		ended.Store(true)
		fcancel()
		if !stop() {
			reusable = false
		}
	}()
	fetches := 0
	for {
		f, err := cc.read()
		if err != nil {
			return started, false, fmt.Errorf("ipc: read from worker: %w", err)
		}
		if f.seq != seq {
			return started, false, fmt.Errorf("%w: %s frame for render %d during render %d", ErrProtocol, f.typ, f.seq, seq)
		}
		started = true
		switch f.typ {
		case frameChunk:
			if err := ow.write(f.payload); err != nil {
				return true, false, fmt.Errorf("ipc: write response: %w", err)
			}
		case frameFetch:
			var m fetchMsg
			if err := json.Unmarshal(f.payload, &m); err != nil {
				return true, false, fmt.Errorf("%w: bad fetch: %w", ErrProtocol, err)
			}
			fetches++
			if fetches > c.cfg.MaxFetchesPerRender {
				return true, false, ErrFetchLimit
			}
			go fetch(fctx, cc, seq, m, data, ended)
		case frameDone:
			return true, true, nil
		case frameError:
			var w wireError
			if err := json.Unmarshal(f.payload, &w); err != nil {
				return true, false, fmt.Errorf("%w: bad error frame: %w", ErrProtocol, err)
			}
			return true, true, fmt.Errorf("ipc: worker: %w", w.err())
		default:
			return true, false, fmt.Errorf("%w: unexpected %s frame", ErrProtocol, f.typ)
		}
	}
}

// fetch runs data for one fetch and sends the answer, unless the render
// ended first. A late answer that does go out carries the old sequence
// number, and the worker drops it.
func fetch(ctx context.Context, cc *clientConn, seq uint32, m fetchMsg, data gosolid.DataFunc, ended *atomic.Bool) {
	reply := dataMsg{ID: m.ID}
	v, err := callData(ctx, data, m.View, m.Key)
	if err == nil {
		reply.Value, err = json.Marshal(v)
	}
	if err != nil {
		reply.Value, reply.Error = nil, encodeError(err)
	}
	b, err := json.Marshal(reply)
	if err == nil && len(b) > cc.maxWrite {
		err = fmt.Errorf("%w: data %q of view %d is %d bytes, worker limit %d", ErrFrameTooLarge, m.Key, m.View, len(b), cc.maxWrite)
	}
	if err != nil {
		b, _ = json.Marshal(dataMsg{ID: m.ID, Error: encodeError(err)})
	}
	if ended.Load() {
		return
	}
	// A failed write closes the connection, and the render's read fails.
	_ = cc.write(frameData, seq, b)
}

// callData runs data, turning a panic into an error, as the in-process
// engine does.
func callData(ctx context.Context, data gosolid.DataFunc, view int, key string) (v any, err error) {
	defer func() {
		if p := recover(); p != nil {
			err = fmt.Errorf("data %q of view %d panicked: %v", key, view, p)
		}
	}()
	return data(ctx, view, key)
}

func (c *Client) acquire(ctx context.Context) error {
	select {
	case c.sem <- struct{}{}:
		return nil
	default:
	}
	wait := time.NewTimer(c.cfg.AcquireTimeout)
	defer wait.Stop()
	select {
	case c.sem <- struct{}{}:
		return nil
	case <-wait.C:
		return ErrBusy
	case <-ctx.Done():
		return ctx.Err()
	}
}

// conn returns a pooled connection, or dials one when the pool is empty
// or fresh is set.
func (c *Client) conn(ctx context.Context, fresh bool) (*clientConn, error) {
	if !fresh {
		c.mu.Lock()
		if n := len(c.idle); n > 0 {
			cc := c.idle[n-1]
			c.idle[n-1] = nil
			c.idle = c.idle[:n-1]
			c.mu.Unlock()
			return cc, nil
		}
		c.mu.Unlock()
	}
	return c.dial(ctx)
}

func (c *Client) dial(ctx context.Context) (*clientConn, error) {
	dctx, cancel := context.WithTimeout(ctx, c.cfg.DialTimeout)
	defer cancel()
	nc, err := c.cfg.Dial(dctx)
	if err != nil {
		return nil, fmt.Errorf("ipc: dial worker: %w", err)
	}
	wc := newWireConn(nc, c.cfg.MaxFrameBytes, c.cfg.WriteTimeout)
	stop := context.AfterFunc(dctx, func() { _ = nc.Close() })
	err = wc.handshake(c.cfg.DialTimeout)
	if !stop() && err == nil {
		err = dctx.Err()
	}
	if err != nil {
		_ = nc.Close()
		return nil, err
	}
	return &clientConn{wireConn: wc}, nil
}

// put returns cc to the pool, or closes it when the pool is full or the
// client is closed.
func (c *Client) put(cc *clientConn) {
	c.mu.Lock()
	if c.closed || len(c.idle) >= c.cfg.MaxIdleConns {
		c.mu.Unlock()
		_ = cc.close()
		return
	}
	c.idle = append(c.idle, cc)
	c.mu.Unlock()
}

func (c *Client) isClosed() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.closed
}

// Close implements [gosolid.Runtime]. It closes the idle connections;
// connections in use close when their render ends. It is safe to call
// more than once.
func (c *Client) Close() error {
	c.mu.Lock()
	idle := c.idle
	c.idle = nil
	c.closed = true
	c.mu.Unlock()
	for _, cc := range idle {
		_ = cc.close()
	}
	return nil
}

// outWriter writes chunks to the response, flushing after each one, with
// a deadline per write when the writer supports one.
type outWriter struct {
	out         io.Writer
	flusher     http.Flusher
	setDeadline func(time.Time) error
	timeout     time.Duration
	armed       bool
}

func newOutWriter(out io.Writer, timeout time.Duration) *outWriter {
	w := &outWriter{out: out, timeout: timeout}
	w.flusher, _ = out.(http.Flusher)
	switch o := out.(type) {
	case http.ResponseWriter:
		w.setDeadline = http.NewResponseController(o).SetWriteDeadline
	case interface{ SetWriteDeadline(time.Time) error }:
		w.setDeadline = o.SetWriteDeadline
	}
	return w
}

func (w *outWriter) write(p []byte) (err error) {
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("response writer panicked: %v", r)
		}
	}()
	if w.setDeadline != nil {
		err := w.setDeadline(time.Now().Add(w.timeout))
		switch {
		case err == nil:
			w.armed = true
		case errors.Is(err, http.ErrNotSupported):
			w.setDeadline = nil
		}
	}
	if _, err := w.out.Write(p); err != nil {
		return err
	}
	if w.flusher != nil {
		w.flusher.Flush()
	}
	return nil
}

// clearDeadline clears the write deadline, or it would still be set for
// whatever the handler writes next.
func (w *outWriter) clearDeadline() {
	if w.armed && w.setDeadline != nil {
		_ = w.setDeadline(time.Time{})
	}
}
