// Command api is the app's one binary. It serves the JSON API under /api/
// and the GoSolid web UI from apps/web on every other path, on one port.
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

	webui "gosolid-app/apps/web"

	"github.com/lunarhue/gosolid/go/gosolid"
)

// inProcessBackend gives the web UI's loaders the API's data with a plain
// function call: no HTTP hop, since both run in this binary.
type inProcessBackend struct{}

func (inProcessBackend) Site(context.Context) (webui.Site, error) {
	s := site()
	return webui.Site{Name: s.Name, GoVersion: s.GoVersion}, nil
}

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, "gosolid-app:", err)
		os.Exit(1)
	}
}

func run() error {
	addr := flag.String("addr", "127.0.0.1:8080", "address to listen on")
	flag.Parse()

	// `vite` in apps/web sets GOSOLID_DEV when it starts this binary, built
	// with -tags gosolid_dev. Then the Vite dev server serves the client,
	// routes.json and ssr.js, and the embedded dist/ is ignored. A
	// production build has no dev mode and fails here if GOSOLID_DEV is set.
	dev := os.Getenv("GOSOLID_DEV")
	web, err := webui.New(inProcessBackend{},
		gosolid.WithDevProxy(dev),
		gosolid.WithLogger(gosolid.LoggerConfig{SetDefault: true}),
	)
	if err != nil {
		return err
	}
	defer func() { _ = web.Close() }()

	mux := http.NewServeMux()
	routes(mux)
	mux.Handle("/", web)

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	var lc net.ListenConfig
	ln, err := lc.Listen(ctx, "tcp", *addr)
	if err != nil {
		return err
	}
	srv := &http.Server{Handler: mux, ReadHeaderTimeout: 10 * time.Second}
	go func() {
		<-ctx.Done()
		shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutdown)
	}()
	if dev != "" {
		if err := web.NotifyDevServerReady(ctx); err != nil {
			slog.Warn("telling Vite the server is up", "err", err)
		}
	} else {
		slog.Info("listening", "addr", "http://"+ln.Addr().String(), "build", web.BuildID())
	}
	if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}
