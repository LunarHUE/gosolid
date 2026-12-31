# runtime/ipc

Package `ipc` renders pages in a separate worker process over a Unix socket, so
an app server built with `CGO_ENABLED=0` can use the cgo QuickJS engine. The
[root README](../../../README.md#servers-built-without-cgo) shows the setup, and
`go doc github.com/lunarhue/gosolid/go/runtime/ipc` describes the protocol.

## Check that the worker is ready

Call `Client.Ping` from the app server's readiness endpoint:

```go
ssr, err := ipc.NewClient(ipc.ClientConfig{Socket: "/run/myapp/ssr.sock"})
if err != nil {
	log.Fatal(err)
}

mux.HandleFunc("GET /readyz", func(w http.ResponseWriter, r *http.Request) {
	if err := ssr.Ping(r.Context()); err != nil {
		http.Error(w, "ssr worker not ready", http.StatusServiceUnavailable)
		return
	}
	w.WriteHeader(http.StatusNoContent)
})
```

`Ping` dials a new connection, completes the hello exchange and closes it. The
worker logs nothing. `gosolid-ssr` and `worker.Run` load the bundle before they
answer, so a nil error also means the bundle loaded. `Ping` doesn't render, so
it won't catch a page that throws.

`ClientConfig.DialTimeout`, one second by default, and the context you pass bound
the call. The connection doesn't count toward `MaxConns`, so `Ping` succeeds
while every connection is rendering.

Don't use a bare `net.Dial` as the check. Under systemd socket activation,
systemd holds the socket open and the dial can succeed before the worker is
healthy, or while it is restarting. `Ping` needs the worker's hello.

`Ping` is a method on `*ipc.Client` and isn't part of `gosolid.Runtime`, so
keep the client in a variable of its own type.

## What the worker logs for a failed hello

| Connection | Level |
| --- | --- |
| Completes the hello, then closes, as `Ping` does | nothing |
| Closes before sending any of its hello | `DEBUG` |
| Sends no hello within `ServerConfig.HandshakeTimeout`, five seconds by default | `WARN` |
| Sends a partial or malformed hello, or another protocol version | `WARN` |
