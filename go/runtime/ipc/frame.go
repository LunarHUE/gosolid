package ipc

import (
	"bufio"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"sync"
	"time"
)

// protocolVersion is the version both sides send in their hello frame.
const protocolVersion = 1

// DefaultMaxFrameBytes is the largest frame payload a peer may send unless
// a config says otherwise. It bounds the memory one frame can make the
// reader allocate.
const DefaultMaxFrameBytes = 16 << 20

// minFrameBytes is the smallest frame limit a config may set. Control
// frames must always fit.
const minFrameBytes = 4 << 10

// headerSize is the frame header: payload length, type, sequence number.
const headerSize = 9

// frameType says what a frame's payload holds.
type frameType uint8

const (
	// frameHello opens a connection, both ways. Payload: helloMsg.
	frameHello frameType = iota + 1
	// frameRender starts a render, client to worker. Payload: renderMsg.
	frameRender
	// frameData answers a fetch, client to worker. Payload: dataMsg.
	frameData
	// frameFetch asks the client for data, worker to client. Payload:
	// fetchMsg.
	frameFetch
	// frameChunk carries response bytes, worker to client.
	frameChunk
	// frameDone ends a render that succeeded, worker to client. No payload.
	frameDone
	// frameError ends a render that failed, worker to client. Payload:
	// wireError.
	frameError
)

func (t frameType) String() string {
	switch t {
	case frameHello:
		return "hello"
	case frameRender:
		return "render"
	case frameData:
		return "data"
	case frameFetch:
		return "fetch"
	case frameChunk:
		return "chunk"
	case frameDone:
		return "done"
	case frameError:
		return "error"
	}
	return fmt.Sprintf("frame(%d)", uint8(t))
}

// ErrFrameTooLarge means a peer announced a frame over the reader's
// limit, or a frame to send was over the peer's. A connection that
// received one is closed.
var ErrFrameTooLarge = errors.New("ipc: frame too large")

// ErrProtocol means the peer sent a frame that breaks the protocol. The
// connection is closed.
var ErrProtocol = errors.New("ipc: protocol error")

// errPartialFrame means the connection failed after the first byte of a
// frame and before its last.
var errPartialFrame = errors.New("partial frame")

type frame struct {
	typ     frameType
	seq     uint32
	payload []byte
}

// wireConn frames one net.Conn. read must run on one goroutine at a time.
// write may run on many: it holds a lock for the whole frame, so frames
// never interleave. A failed write closes the connection, since a frame
// cut short would desync the stream.
type wireConn struct {
	nc       net.Conn
	r        *bufio.Reader
	maxRead  int // the most this side accepts
	maxWrite int // the most the peer accepts, from its hello

	writeTimeout time.Duration

	wmu sync.Mutex
	hdr [headerSize]byte
}

func newWireConn(nc net.Conn, maxRead int, writeTimeout time.Duration) *wireConn {
	return &wireConn{
		nc:           nc,
		r:            bufio.NewReaderSize(nc, 32<<10),
		maxRead:      maxRead,
		maxWrite:     minFrameBytes,
		writeTimeout: writeTimeout,
	}
}

// read returns the next frame. Its payload is a new slice the caller may
// keep. An error in the middle of a frame matches errPartialFrame, so a
// bare io.EOF means the peer closed between frames.
func (c *wireConn) read() (frame, error) {
	var hdr [headerSize]byte
	if n, err := io.ReadFull(c.r, hdr[:]); err != nil {
		if n > 0 {
			err = fmt.Errorf("%w: %w", errPartialFrame, err)
		}
		return frame{}, err
	}
	n := binary.BigEndian.Uint32(hdr[0:4])
	f := frame{typ: frameType(hdr[4]), seq: binary.BigEndian.Uint32(hdr[5:9])}
	if uint64(n) > uint64(c.maxRead) {
		return frame{}, fmt.Errorf("%w: %s frame of %d bytes, limit %d", ErrFrameTooLarge, f.typ, n, c.maxRead)
	}
	if n > 0 {
		f.payload = make([]byte, n)
		if _, err := io.ReadFull(c.r, f.payload); err != nil {
			return frame{}, fmt.Errorf("%w: %w", errPartialFrame, err)
		}
	}
	return f, nil
}

// write sends one frame. The frame must fit the peer's limit.
func (c *wireConn) write(t frameType, seq uint32, payload []byte) error {
	if len(payload) > c.maxWrite {
		return fmt.Errorf("%w: %s frame of %d bytes, peer limit %d", ErrFrameTooLarge, t, len(payload), c.maxWrite)
	}
	c.wmu.Lock()
	defer c.wmu.Unlock()
	if c.writeTimeout > 0 {
		_ = c.nc.SetWriteDeadline(time.Now().Add(c.writeTimeout))
	}
	binary.BigEndian.PutUint32(c.hdr[0:4], uint32(len(payload)))
	c.hdr[4] = byte(t)
	binary.BigEndian.PutUint32(c.hdr[5:9], seq)
	bufs := net.Buffers{c.hdr[:], payload}
	if _, err := bufs.WriteTo(c.nc); err != nil {
		_ = c.nc.Close()
		return err
	}
	return nil
}

// writeJSON sends v as a frame's payload.
func (c *wireConn) writeJSON(t frameType, seq uint32, v any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return c.write(t, seq, b)
}

func (c *wireConn) close() error { return c.nc.Close() }

// helloMsg opens a connection.
type helloMsg struct {
	Version       int `json:"version"`
	MaxFrameBytes int `json:"maxFrameBytes"`
}

// handshake sends this side's hello, reads the peer's, and sets maxWrite
// from it. The whole exchange must finish within timeout.
func (c *wireConn) handshake(timeout time.Duration) error {
	if timeout > 0 {
		deadline := time.Now().Add(timeout)
		_ = c.nc.SetDeadline(deadline)
		defer func() { _ = c.nc.SetDeadline(time.Time{}) }()
	}
	if err := c.writeJSON(frameHello, 0, helloMsg{Version: protocolVersion, MaxFrameBytes: c.maxRead}); err != nil {
		return fmt.Errorf("ipc: send hello: %w", err)
	}
	f, err := c.read()
	if err != nil {
		return fmt.Errorf("ipc: read hello: %w", err)
	}
	if f.typ != frameHello {
		return fmt.Errorf("%w: got a %s frame before hello", ErrProtocol, f.typ)
	}
	var h helloMsg
	if err := json.Unmarshal(f.payload, &h); err != nil {
		return fmt.Errorf("%w: bad hello: %w", ErrProtocol, err)
	}
	if h.Version != protocolVersion {
		return fmt.Errorf("%w: peer speaks version %d, this side %d", ErrProtocol, h.Version, protocolVersion)
	}
	if h.MaxFrameBytes < minFrameBytes {
		return fmt.Errorf("%w: peer frame limit %d is under %d", ErrProtocol, h.MaxFrameBytes, minFrameBytes)
	}
	c.maxWrite = h.MaxFrameBytes
	return nil
}

// frameLimit returns n, or the default when n is zero or negative, and
// never less than minFrameBytes.
func frameLimit(n int) int {
	if n <= 0 {
		return DefaultMaxFrameBytes
	}
	return max(n, minFrameBytes)
}
