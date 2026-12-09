// Package ipc runs SSR in a separate worker process and talks to it over a
// Unix domain socket, so a Go server built with CGO_ENABLED=0 (a FIPS or
// otherwise hardened binary) can still render pages with the cgo QuickJS
// engine.
//
// The package has two halves and no cgo:
//
//   - [Client] is a [gosolid.Runtime]. Hand it to [gosolid.WithRuntime] in
//     the app server. It keeps a pool of connections to the worker and
//     redials when the worker restarts.
//   - [Server] serves any [gosolid.Runtime] on a [net.Listener]. The
//     worker process wraps the QuickJS engine in one; see the
//     runtime/ipc/worker package and cmd/gosolid-ssr.
//
// [Listen] opens a Unix socket at a path, and [SystemdListeners] picks up
// sockets systemd passed with socket activation (LISTEN_FDS).
//
// # Protocol
//
// Every frame is a 9-byte header followed by a payload: a big-endian
// uint32 payload length, a one-byte frame type, and a big-endian uint32
// render sequence number. A peer that announces a payload over its
// reader's limit ([DefaultMaxFrameBytes] unless configured) is dropped
// before anything is allocated.
//
// A connection starts with a hello frame each way, carrying the protocol
// version and the sender's frame limit. It then carries one render at a
// time:
//
//	client                          worker
//	render {url, views, ...}  ->
//	                          <-    chunk <html bytes>
//	                          <-    fetch {id, view, key}
//	data {id, value | error}  ->
//	                          <-    chunk <html bytes>
//	                          <-    done | error {message, kind, busy}
//
// Chunks reach the response writer in order, each one followed by a
// flush, so the shell streams before slow loaders finish. A fetch runs the
// app's [gosolid.DataFunc] in the client process, so loaders, middleware
// values and telemetry stay in the app server. The worker never sees a
// capability name or input.
//
// To cancel a render the client closes the connection. The worker sees
// the read fail and cancels the render's context. After done or error the
// connection goes back to the pool. Frames carry the render's sequence
// number, and each side ignores late frames from a render that already
// ended.
package ipc
