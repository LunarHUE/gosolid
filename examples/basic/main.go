// Command basic is the smallest SolidGo app: one Go binary that embeds its
// Vite build and serves pages, /_data and /_client from it.
//
// Build it with solidgo build, which writes src/capabilities.gen.ts, runs
// vite build into dist/ and compiles bin/server with dist/ embedded.
package main

import (
	"context"
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"errors"
	"flag"
	"fmt"
	"io/fs"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/lunarhue/solidgo/go/engine/quickjs"
	"github.com/lunarhue/solidgo/go/solidgo"
)

// dist holds routes.json, ssr.js and client/ from vite build. A fresh
// checkout has only .gitkeep here, so the package builds before the
// frontend does; that binary has no pages to serve.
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
	flag.Parse()

	web, err := fs.Sub(dist, "dist")
	if err != nil {
		return err
	}
	dev := os.Getenv("SOLIDGO_DEV")
	if dev != "" {
		// One dev logger for the app's own slog calls, the App and JS
		// console output. Under Vite it writes JSON for the plugin to format
		// (SOLIDGO_LOG_FORMAT=json); run by hand, it writes the same aligned
		// lines itself.
		slog.SetDefault(slog.New(solidgo.NewDevHandler(os.Stderr, solidgo.DevLogOptions{})))
	}
	if *buildID == "" {
		// In dev, dist/ may hold an old prod build, so its hash would name the wrong build.
		if dev != "" {
			*buildID = solidgo.DevBuildID
		} else {
			*buildID = hashBuild(web)
		}
	}

	opts := []solidgo.Option{solidgo.WithBuildID(*buildID), solidgo.WithLogger(slog.Default())}
	if dev != "" {
		// solidgo dev: Vite serves the client, routes.json and ssr.js live.
		web = nil
		opts = append(opts, solidgo.WithDevProxy(dev), solidgo.WithDevRuntimeFactory(newRuntime))
	} else if bundle, err := fs.ReadFile(web, "ssr.js"); err == nil {
		rt, err := newRuntime(bundle)
		if err != nil {
			return err
		}
		defer func() { _ = rt.Close() }()
		opts = append(opts, solidgo.WithRuntime(rt))
	} else {
		slog.Warn("dist/ssr.js is missing, so pages answer 503; run solidgo build")
	}

	app := solidgo.New(web, opts...)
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
	}
	if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

func newRuntime(bundle []byte) (solidgo.Runtime, error) {
	return quickjs.New(quickjs.Config{Bundle: bundle, Logger: slog.Default()})
}

// hashBuild names the embedded build by its server bundle and route
// table, so every vite build that changes them gets a new ID.
func hashBuild(web fs.FS) string {
	h := sha256.New()
	for _, name := range []string{"routes.json", "ssr.js"} {
		b, err := fs.ReadFile(web, name)
		if err != nil {
			return "dev"
		}
		h.Write(b)
	}
	return hex.EncodeToString(h.Sum(nil))[:12]
}
