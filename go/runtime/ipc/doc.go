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
// # Dev mode
//
// With [gosolid.WithRuntime] and a [Client] alone, page edits don't reach the
// server HTML in dev, because the worker keeps rendering the bundle it started
// with. Add a [gosolid.WithRuntimeFactory] in a file that only dev builds
// compile:
//
//	//go:build gosolid_dev
//
//	func devOptions() []gosolid.Option {
//		return []gosolid.Option{gosolid.WithRuntimeFactory(quickjs.Factory(quickjs.Config{}))}
//	}
//
// A !gosolid_dev file returns nil instead, so the production build still works
// with CGO_ENABLED=0. With a dev proxy the App renders the live bundle through
// the factory. Without one it uses the Client.
//
// # Timeouts
//
// The worker's runtime and the Client each bound a render, loaders included.
// QuickJS defaults to 5 seconds and [ClientConfig.RenderTimeout] to 10. When
// the worker's limit passes first, [Client.Render] returns an error that
// matches context.DeadlineExceeded, but the contexts of loaders still running
// are canceled, so their ctx.Err() is context.Canceled. A loader can't tell
// that from a client that disconnected. When the Client's limit passes first,
// loaders see context.DeadlineExceeded.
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
// server function name or input.
//
// To cancel a render the client closes the connection. The worker sees
// the read fail and cancels the render's context. After done or error the
// connection goes back to the pool. Frames carry the render's sequence
// number, and each side ignores late frames from a render that already
// ended.
package ipc
