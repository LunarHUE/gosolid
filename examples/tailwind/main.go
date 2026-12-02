// Command tailwind is a GoSolid app styled with Tailwind CSS v4: one Go
// binary that embeds its Vite build, Tailwind's stylesheet included.
//
// Build it with `bun run build:app`, which runs gosolid gen, vite build into
// dist/ and go build into bin/server.
package main

import (
	"context"
	"embed"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/lunarhue/gosolid/go/engine/quickjs"
	"github.com/lunarhue/gosolid/go/gosolid"
)

// dist holds routes.json, ssr.js and client/ from vite build. A fresh
// checkout has only the .gitkeep files, so the package compiles before the
// frontend is built; that binary only works behind the Vite dev server.
//
//go:embed all:dist
var dist embed.FS

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, "tailwind:", err)
		os.Exit(1)
	}
}

func run() error {
	addr := flag.String("addr", "127.0.0.1:8090", "address to listen on")
	slow := flag.Duration("slow", 600*time.Millisecond, "how long the activity loader takes")
	flag.Parse()

	// Under vite, GOSOLID_DEV is the Vite dev server, which serves the
	// client, routes.json and ssr.js live. dist/ is ignored then.
	dev := os.Getenv("GOSOLID_DEV")
	app, err := gosolid.New(
		gosolid.WithDist(dist),
		gosolid.WithDevProxy(dev),
		gosolid.WithRuntimeFactory(quickjs.Factory(quickjs.Config{})),
		gosolid.WithLogger(gosolid.LoggerConfig{SetDefault: true}),
	)
	if err != nil {
		return err
	}
	defer func() { _ = app.Close() }()
	register(app, *slow)

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	var lc net.ListenConfig
	ln, err := lc.Listen(ctx, "tcp", *addr)
	if err != nil {
		return err
	}
	srv := &http.Server{Handler: app, ReadHeaderTimeout: 10 * time.Second}
	go func() {
		<-ctx.Done()
		shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutdown)
	}()
	if dev != "" {
		if err := app.NotifyDevServerReady(ctx); err != nil {
			slog.Warn("telling Vite the server is up", "err", err)
		}
	} else {
		slog.Info("listening", "addr", "http://"+ln.Addr().String(), "build", app.BuildID())
	}
	if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}
