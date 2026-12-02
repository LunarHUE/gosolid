// Command peek-graphql is the example's web server: one Go binary that
// embeds its Vite build, renders pages with peeks stacked from ?p=, and
// loads their data through GraphQL.
//
// Without -api it runs the GraphQL backend in the same process. With
// -api, or API_URL, it sends every query to that API server instead, such
// as cmd/api or a controller on another machine.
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
	"strings"
	"syscall"
	"time"

	"github.com/lunarhue/gosolid/examples/peek-graphql/backend"
	"github.com/lunarhue/gosolid/examples/peek-graphql/webui"
	"github.com/lunarhue/gosolid/go/engine/quickjs"
	"github.com/lunarhue/gosolid/go/gosolid"
)

// dist holds routes.json, ssr.js and client/ from vite build. A fresh
// checkout has only .gitkeep here, so the package builds before the
// frontend does; that binary runs only with Vite in front (bun run dev).
//
//go:embed all:dist
var dist embed.FS

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, "peek-graphql:", err)
		os.Exit(1)
	}
}

func run() error {
	addr := flag.String("addr", "127.0.0.1:8080", "address to listen on")
	api := flag.String("api", os.Getenv("API_URL"), "base URL of a GraphQL API server, such as http://127.0.0.1:8081 (default: run the backend in process)")
	buildID := flag.String("build-id", os.Getenv("BUILD_ID"), "build ID sent as X-Build-ID (default: a hash of the embedded build)")
	flag.Parse()

	var b backend.Backend = backend.NewInProcess(nil)
	if *api != "" {
		remote, err := backend.NewRemote(strings.TrimSuffix(*api, "/")+"/graphql", nil)
		if err != nil {
			return err
		}
		b = remote
	}

	// With Vite in front, GOSOLID_DEV is the Vite dev server: it serves
	// the client, routes.json and ssr.js live, and dist/ is ignored.
	dev := os.Getenv("GOSOLID_DEV")
	opts := []gosolid.Option{
		gosolid.WithDist(dist),
		gosolid.WithDevProxy(dev),
		gosolid.WithRuntimeFactory(quickjs.Factory(quickjs.Config{})),
		gosolid.WithLogger(gosolid.LoggerConfig{SetDefault: true}),
	}
	if *buildID != "" {
		opts = append(opts, gosolid.WithBuildID(*buildID))
	}
	app, err := webui.New(b, opts...)
	if err != nil {
		return err
	}
	defer func() { _ = app.Close() }()
	if *api != "" {
		slog.Info("sending GraphQL to the API server", "api", *api)
	}

	mux := http.NewServeMux()
	// The same backend answers GraphQL from outside the app, for curl and
	// other clients.
	mux.Handle("/graphql", backend.Handler(b))
	mux.Handle("/", app)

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
		if err := app.NotifyDevServerReady(ctx); err != nil {
			slog.Warn("telling Vite the server is up", "err", err)
		}
	}
	if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}
