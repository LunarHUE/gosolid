package ipc

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/lunarhue/gosolid/go/gosolid"
)

// ErrServerClosed is what [Server.Serve] returns after [Server.Shutdown]
// or [Server.Close].
var ErrServerClosed = errors.New("ipc: server closed")

// ServerConfig configures a [Server]. Zero fields take the defaults their
// docs name.
type ServerConfig struct {
	// Logger gets protocol errors and connections that fail their hello,
	// at warn level. A client that closes its connection before sending
	// any of its hello, as a dial-and-close probe does, is logged at debug
	// level. Defaults to slog.Default().
	Logger *slog.Logger
	// MaxFrameBytes caps the payload of a frame a client may send.
	// Defaults to [DefaultMaxFrameBytes].
	MaxFrameBytes int
	// WriteTimeout bounds each frame written to a client. A client that
	// stops reading fails the render's next write. Defaults to five
	// seconds.
	WriteTimeout time.Duration
	// HandshakeTimeout bounds the hello exchange on a new connection.
	// Defaults to five seconds.
	HandshakeTimeout time.Duration
}

// Server serves a [gosolid.Runtime] to [Client]s. Each connection runs
// one render at a time. The Server never closes its Runtime.
type Server struct {
	rt  gosolid.Runtime
	cfg ServerConfig
	log *slog.Logger

	// base is the parent of every render's context. Close cancels it.
	base   context.Context
	cancel context.CancelFunc

	mu        sync.Mutex
	listeners map[net.Listener]struct{}
	conns     map[*serverConn]struct{}
	shutdown  bool
	wg        sync.WaitGroup // one per tracked connection
}

// NewServer returns a Server that renders with rt.
func NewServer(rt gosolid.Runtime, cfg ServerConfig) *Server {
	if cfg.Logger == nil {
		cfg.Logger = slog.Default()
	}
	cfg.MaxFrameBytes = frameLimit(cfg.MaxFrameBytes)
	if cfg.WriteTimeout <= 0 {
		cfg.WriteTimeout = 5 * time.Second
	}
	if cfg.HandshakeTimeout <= 0 {
		cfg.HandshakeTimeout = 5 * time.Second
	}
	base, cancel := context.WithCancel(context.Background())
	return &Server{
		rt:        rt,
		cfg:       cfg,
		log:       cfg.Logger,
		base:      base,
		cancel:    cancel,
		listeners: make(map[net.Listener]struct{}),
		conns:     make(map[*serverConn]struct{}),
	}
}

// Serve accepts connections on l and serves each on a goroutine of its
// own. It closes l when it returns. After [Server.Shutdown] or
// [Server.Close] it returns [ErrServerClosed]; otherwise the error from
// Accept. Serve may run on several listeners at once.
func (s *Server) Serve(l net.Listener) error {
	defer func() { _ = l.Close() }()
	if !s.trackListener(l, true) {
		return ErrServerClosed
	}
	defer s.trackListener(l, false)
	var delay time.Duration
	for {
		nc, err := l.Accept()
		if err != nil {
			if s.isShutdown() {
				return ErrServerClosed
			}
			var te interface{ Temporary() bool }
			if errors.As(err, &te) && te.Temporary() {
				delay = min(max(2*delay, 5*time.Millisecond), time.Second)
				s.log.Warn("ipc: accept failed, retrying", "err", err, "delay", delay)
				time.Sleep(delay)
				continue
			}
			return err
		}
		delay = 0
		sc := &serverConn{s: s, wc: newWireConn(nc, s.cfg.MaxFrameBytes, s.cfg.WriteTimeout)}
		if !s.trackConn(sc) {
			_ = nc.Close()
			continue
		}
		go s.serveConn(sc)
	}
}

// Shutdown stops the Server without interrupting renders: it closes the
// listeners and idle connections, then waits for each render in flight to
// finish and closes its connection. When ctx ends first, it closes
// everything as [Server.Close] does and returns ctx's error.
func (s *Server) Shutdown(ctx context.Context) error {
	s.mu.Lock()
	s.shutdown = true
	for l := range s.listeners {
		_ = l.Close()
	}
	for sc := range s.conns {
		if sc.renders == 0 {
			_ = sc.wc.close()
		}
	}
	s.mu.Unlock()
	done := make(chan struct{})
	go func() {
		s.wg.Wait()
		close(done)
	}()
	select {
	case <-done:
		return nil
	case <-ctx.Done():
		_ = s.Close()
		return ctx.Err()
	}
}

// Close stops the Server at once: it closes the listeners and every
// connection and cancels the renders in flight. It doesn't wait for them.
func (s *Server) Close() error {
	s.mu.Lock()
	s.shutdown = true
	for l := range s.listeners {
		_ = l.Close()
	}
	for sc := range s.conns {
		_ = sc.wc.close()
	}
	s.mu.Unlock()
	s.cancel()
	return nil
}

func (s *Server) isShutdown() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.shutdown
}

func (s *Server) trackListener(l net.Listener, add bool) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !add {
		delete(s.listeners, l)
		return true
	}
	if s.shutdown {
		return false
	}
	s.listeners[l] = struct{}{}
	return true
}

func (s *Server) trackConn(sc *serverConn) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.shutdown {
		return false
	}
	s.conns[sc] = struct{}{}
	s.wg.Add(1)
	return true
}

// serverConn is one client connection. cur and renders are guarded by
// Server.mu.
type serverConn struct {
	s  *Server
	wc *wireConn

	// cur is the render in flight, which data frames go to.
	cur *serverRender
	// renders counts render goroutines that haven't sent their last frame.
	// A connection with none is idle, and Shutdown closes it.
	renders int
	// wg waits for the render goroutines.
	wg sync.WaitGroup
}

// serverRender is one render on a connection.
type serverRender struct {
	sc     *serverConn
	seq    uint32
	ctx    context.Context
	cancel context.CancelFunc
	nextID atomic.Uint64

	mu      sync.Mutex
	pending map[uint64]chan dataMsg
}

func (s *Server) serveConn(sc *serverConn) {
	defer func() {
		_ = sc.wc.close()
		s.mu.Lock()
		if r := sc.cur; r != nil {
			r.cancel()
		}
		s.mu.Unlock()
		sc.wg.Wait()
		s.mu.Lock()
		delete(s.conns, sc)
		s.mu.Unlock()
		s.wg.Done()
	}()
	if err := sc.wc.handshake(s.cfg.HandshakeTimeout); err != nil {
		switch {
		case s.isShutdown():
		case hungUp(err):
			s.log.Debug("ipc: client closed before hello", "err", err)
		default:
			s.log.Warn("ipc: hello failed", "err", err)
		}
		return
	}
	for {
		f, err := sc.wc.read()
		if err != nil {
			if errors.Is(err, ErrFrameTooLarge) {
				s.log.Warn("ipc: dropping client", "err", err)
			}
			// Anything else is the client hanging up, or a render it
			// canceled.
			return
		}
		switch f.typ {
		case frameRender:
			if !sc.start(f) {
				return
			}
		case frameData:
			sc.deliver(f)
		default:
			s.log.Warn("ipc: dropping client", "err", fmt.Errorf("%w: unexpected %s frame", ErrProtocol, f.typ))
			return
		}
	}
}

// hungUp reports whether a handshake failed because the client closed the
// connection, and not partway through a frame. Which error that gives
// depends on when it closed: a write after it gets EPIPE, and a read gets
// EOF, or ECONNRESET when the client never read the server's hello.
func hungUp(err error) bool {
	if errors.Is(err, errPartialFrame) {
		return false
	}
	return errors.Is(err, io.EOF) || errors.Is(err, syscall.EPIPE) || errors.Is(err, syscall.ECONNRESET)
}

// start begins the render in f. It reports false when the connection
// should close: the Server is shutting down, or the client started a
// render while one was in flight.
func (sc *serverConn) start(f frame) bool {
	s := sc.s
	ctx, cancel := context.WithCancel(s.base)
	r := &serverRender{sc: sc, seq: f.seq, ctx: ctx, cancel: cancel, pending: make(map[uint64]chan dataMsg)}
	s.mu.Lock()
	switch {
	case s.shutdown:
		s.mu.Unlock()
		cancel()
		return false
	case sc.cur != nil:
		s.mu.Unlock()
		cancel()
		s.log.Warn("ipc: dropping client", "err", fmt.Errorf("%w: render %d started during render %d", ErrProtocol, f.seq, sc.cur.seq))
		return false
	}
	sc.cur = r
	sc.renders++
	sc.wg.Add(1)
	s.mu.Unlock()
	go sc.run(r, f.payload)
	return true
}

// run renders and sends the last frame, done or error.
func (sc *serverConn) run(r *serverRender, payload []byte) {
	s := sc.s
	defer sc.wg.Done()
	msg, err := decodeRender(payload)
	if err == nil {
		err = callRender(r.ctx, s.rt, msg.request(), r.data, chunkWriter{wc: sc.wc, seq: r.seq})
	} else {
		err = fmt.Errorf("ipc: bad render request: %w", err)
	}
	r.cancel()
	// From here a render frame starts the next render, and data frames
	// for this one are dropped.
	s.mu.Lock()
	if sc.cur == r {
		sc.cur = nil
	}
	s.mu.Unlock()
	// When the client hung up, this write fails, which is fine.
	if err == nil {
		_ = sc.wc.write(frameDone, r.seq, nil)
	} else {
		_ = sc.wc.writeJSON(frameError, r.seq, encodeError(err))
	}
	s.mu.Lock()
	sc.renders--
	closeNow := s.shutdown && sc.renders == 0
	s.mu.Unlock()
	if closeNow {
		_ = sc.wc.close()
	}
}

// callRender runs rt.Render, turning a panic into an error, so a runtime
// that panics can't take the worker down.
func callRender(ctx context.Context, rt gosolid.Runtime, req gosolid.RenderRequest, data gosolid.DataFunc, out io.Writer) (err error) {
	defer func() {
		if p := recover(); p != nil {
			err = fmt.Errorf("ipc: runtime panicked: %v", p)
		}
	}()
	return rt.Render(ctx, req, data, out)
}

// deliver hands a data frame to the fetch waiting for it. Frames for a
// render that ended, or a fetch that gave up, are dropped.
func (sc *serverConn) deliver(f frame) {
	s := sc.s
	s.mu.Lock()
	r := sc.cur
	s.mu.Unlock()
	if r == nil || r.seq != f.seq {
		return
	}
	var m dataMsg
	if err := json.Unmarshal(f.payload, &m); err != nil {
		// Without an ID there is no fetch to fail; it ends with the render.
		s.log.Warn("ipc: bad data frame", "err", err)
		return
	}
	r.mu.Lock()
	ch, ok := r.pending[m.ID]
	delete(r.pending, m.ID)
	r.mu.Unlock()
	if ok {
		ch <- m // buffered, and only this send
	}
}

// data is the DataFunc the runtime gets: it asks the client to run the
// app's DataFunc and waits for the answer.
func (r *serverRender) data(ctx context.Context, view int, key string) (any, error) {
	id := r.nextID.Add(1)
	ch := make(chan dataMsg, 1)
	r.mu.Lock()
	r.pending[id] = ch
	r.mu.Unlock()
	defer func() {
		r.mu.Lock()
		delete(r.pending, id)
		r.mu.Unlock()
	}()
	if err := r.sc.wc.writeJSON(frameFetch, r.seq, fetchMsg{ID: id, View: view, Key: key}); err != nil {
		return nil, fmt.Errorf("ipc: send fetch: %w", err)
	}
	select {
	case m := <-ch:
		if m.Error != nil {
			return nil, m.Error.err()
		}
		if len(m.Value) == 0 {
			return nil, nil
		}
		return json.RawMessage(m.Value), nil
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-r.ctx.Done():
		return nil, r.ctx.Err()
	}
}

// chunkWriter sends what the runtime writes as chunk frames, split to fit
// the client's frame limit. It doesn't buffer, so every write reaches the
// client right away.
type chunkWriter struct {
	wc  *wireConn
	seq uint32
}

func (w chunkWriter) Write(p []byte) (int, error) {
	n := 0
	for len(p) > 0 {
		k := min(len(p), w.wc.maxWrite)
		if err := w.wc.write(frameChunk, w.seq, p[:k]); err != nil {
			return n, err
		}
		n += k
		p = p[k:]
	}
	return n, nil
}
