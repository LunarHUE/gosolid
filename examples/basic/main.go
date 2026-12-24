// Command basic is the smallest GoSolid app: one Go binary that embeds its
// Vite build and serves pages, /_data and /_client from it.
//
// Build it with gosolid build, which writes .gosolid/capabilities.gen.d.ts, runs
// vite build into dist/ and compiles bin/server with dist/ embedded.
package main

import (
	"cmp"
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

	"github.com/lunarhue/gosolid/go/engine/quickjs"
	"github.com/lunarhue/gosolid/go/gosolid"
)

// dist holds routes.json, ssr.js and client/ from vite build. A fresh
// checkout has only .gitkeep here, so the package builds before the
// frontend does; that binary runs only under `vite`, which starts it.
//
//go:embed all:dist
var dist embed.FS

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, "basic:", err)
		os.Exit(1)
	}
}

func run() error {
	addr := flag.String("addr", "127.0.0.1:8080", "address to listen on")
	buildID := flag.String("build-id", os.Getenv("BUILD_ID"), "build ID sent as X-Build-ID (default: a hash of the embedded build)")
	slow := flag.Duration("slow", 800*time.Millisecond, "how long the slow metrics loader takes")
	trailingSlash := flag.String("trailing-slash", cmp.Or(os.Getenv("TRAILING_SLASH"), string(gosolid.TrailingSlashRedirect)), "page paths: redirect, always or preserve")
	rewrites := strings.Fields(os.Getenv("REWRITES"))
	flag.Func("rewrite", "serve one path as another, as in /machines/new=/machines/m40; repeatable (default: REWRITES, separated by spaces)", func(rule string) error {
		rewrites = append(rewrites, rule)
		return nil
	})
	flag.Parse()

	// When `vite` starts this binary, GOSOLID_DEV is the Vite dev server: it serves the
	// client, routes.json and ssr.js live, and dist/ is ignored.
	dev := os.Getenv("GOSOLID_DEV")
	opts := []gosolid.Option{
		gosolid.WithDist(dist),
		gosolid.WithDevProxy(dev),
		gosolid.WithTrailingSlash(gosolid.TrailingSlash(*trailingSlash)),
		gosolid.WithRuntimeFactory(quickjs.Factory(quickjs.Config{})),
		gosolid.WithLogger(gosolid.LoggerConfig{SetDefault: true}),
	}
	if dev == "" {
		opts = append(opts, gosolid.WithCSPNonce())
	}
	for _, rule := range rewrites {
		from, to, _ := strings.Cut(rule, "=")
		opts = append(opts, gosolid.WithRewrite(from, to))
	}
	if *buildID != "" {
		opts = append(opts, gosolid.WithBuildID(*buildID))
	}
	app, err := gosolid.New(opts...)
	if err != nil {
		return err
	}
	defer func() { _ = app.Close() }()
	register(app, *slow)

	mux := http.NewServeMux()
	mux.HandleFunc("/auth/login", sessionHandler)
	mux.HandleFunc("/auth/logout", sessionHandler)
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
	} else {
		slog.Info("listening", "addr", "http://"+ln.Addr().String(), "build", app.BuildID())
	}
	if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}
