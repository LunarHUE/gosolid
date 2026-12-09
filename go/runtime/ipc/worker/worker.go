//go:build cgo

// Package worker runs the QuickJS engine as an SSR worker process: it
// serves a [quickjs.Runtime] with an [ipc.Server] on a Unix socket, for an
// app server that renders through an [ipc.Client].
//
// cmd/gosolid-ssr wraps [Run] in a command. Call Run from your own main
// instead to embed the bundle or set up logging your way:
//
//	//go:embed dist/ssr.js
//	var bundle []byte
//
//	func main() {
//		ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
//		defer stop()
//		err := worker.Run(ctx, worker.Config{
//			QuickJS: quickjs.Config{Bundle: bundle},
//			Socket:  "/run/myapp/ssr.sock",
//		})
//		if err != nil {
//			log.Fatal(err)
//		}
//	}
//
// The package needs cgo. The app server imports only runtime/ipc, which
// doesn't.
package worker

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"net"
	"time"

	"github.com/lunarhue/gosolid/go/engine/quickjs"
	"github.com/lunarhue/gosolid/go/runtime/ipc"
)

// Config configures [Run].
type Config struct {
	// QuickJS configures the engines: the bundle (Bundle or Bytecode), the
	// pool size, the limits and FreshContextPerRequest. Its Logger
	// defaults to Logger.
	QuickJS quickjs.Config
	// Socket is the Unix socket path to listen on when systemd passed no
	// sockets. See [ipc.Listen].
	Socket string
	// SocketMode is the socket file's mode. Defaults to 0o600, which only
	// lets the worker's own user connect; use 0o660 to admit its group.
	SocketMode fs.FileMode
	// Listeners, when set, are served in place of systemd's sockets or
	// Socket.
	Listeners []net.Listener
	// Server configures the protocol side. Its Logger defaults to Logger.
	Server ipc.ServerConfig
	// ShutdownTimeout bounds how long Run waits, once ctx ends, for renders
	// in flight to finish before it cancels them. Defaults to ten seconds.
	ShutdownTimeout time.Duration
	// Logger gets startup, shutdown and engine output. Defaults to
	// slog.Default().
	Logger *slog.Logger
}

// Run builds the QuickJS runtime and serves it until ctx ends, then shuts
// down gracefully: it stops accepting, lets renders in flight finish
// within [Config.ShutdownTimeout], and closes the runtime.
//
// It listens on the sockets systemd passed (see [ipc.SystemdListeners])
// when there are any, else on [Config.Socket]. It returns an error when
// the bundle doesn't load, there is nothing to listen on, or a listener
// fails; a clean shutdown returns nil.
func Run(ctx context.Context, cfg Config) error {
	log := cfg.Logger
	if log == nil {
		log = slog.Default()
	}
	if cfg.QuickJS.Logger == nil {
		cfg.QuickJS.Logger = log
	}
	if cfg.Server.Logger == nil {
		cfg.Server.Logger = log
	}
	if cfg.SocketMode == 0 {
		cfg.SocketMode = 0o600
	}
	if cfg.ShutdownTimeout <= 0 {
		cfg.ShutdownTimeout = 10 * time.Second
	}

	rt, err := quickjs.New(cfg.QuickJS)
	if err != nil {
		return fmt.Errorf("worker: load bundle: %w", err)
	}
	defer func() { _ = rt.Close() }()

	ls, err := listeners(ctx, cfg)
	if err != nil {
		return err
	}
	srv := ipc.NewServer(rt, cfg.Server)
	served := make(chan error, len(ls))
	addrs := make([]string, len(ls))
	for i, l := range ls {
		addrs[i] = l.Addr().String()
		go func() { served <- srv.Serve(l) }()
	}
	log.Info("gosolid-ssr: listening",
		"sockets", addrs,
		"engine", quickjs.EngineVersion,
		"pool_size", rt.PoolSize(),
		"fresh_context", cfg.QuickJS.FreshContextPerRequest)

	var serveErr error
	select {
	case <-ctx.Done():
	case serveErr = <-served:
		log.Error("gosolid-ssr: listener failed", "err", serveErr)
	}
	sctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), cfg.ShutdownTimeout)
	defer cancel()
	shutErr := srv.Shutdown(sctx)
	if shutErr != nil {
		log.Warn("gosolid-ssr: renders still running at the shutdown deadline were canceled", "timeout", cfg.ShutdownTimeout)
	} else {
		log.Info("gosolid-ssr: stopped")
	}
	if serveErr != nil {
		return fmt.Errorf("worker: serve: %w", serveErr)
	}
	return shutErr
}

func listeners(ctx context.Context, cfg Config) ([]net.Listener, error) {
	if len(cfg.Listeners) > 0 {
		return cfg.Listeners, nil
	}
	ls, err := ipc.SystemdListeners()
	if err != nil {
		return nil, fmt.Errorf("worker: %w", err)
	}
	if len(ls) > 0 {
		return ls, nil
	}
	if cfg.Socket == "" {
		return nil, errors.New("worker: no socket: set Config.Socket, or start under systemd socket activation")
	}
	l, err := ipc.Listen(ctx, cfg.Socket, cfg.SocketMode)
	if err != nil {
		return nil, fmt.Errorf("worker: %w", err)
	}
	return []net.Listener{l}, nil
}
