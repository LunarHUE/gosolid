// Command web is the GoSolid web server. It embeds its Vite build, serves
// pages, /_data and /_client, and reads its data from apps/api at API_URL.
package main

import (
	"context"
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

	"github.com/lunarhue/gosolid/go/gosolid"
)

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, "gosolid-app web:", err)
		os.Exit(1)
	}
}

func run() error {
	addr := flag.String("addr", "127.0.0.1:8080", "address to listen on")
	flag.Parse()

	// `vite` sets GOSOLID_DEV when it starts this binary, built with
	// -tags gosolid_dev. Then the Vite dev server serves the client,
	// routes.json and ssr.js, and dist/ is ignored. A production build
	// has no dev mode and fails here if GOSOLID_DEV is set.
	dev := os.Getenv("GOSOLID_DEV")
	app, err := New(newRemoteBackend(os.Getenv("API_URL")),
		gosolid.WithDevProxy(dev),
		gosolid.WithLogger(gosolid.LoggerConfig{SetDefault: true}),
	)
	if err != nil {
		return err
	}
	defer func() { _ = app.Close() }()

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
