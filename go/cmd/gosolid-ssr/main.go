//go:build cgo

// Command gosolid-ssr is an SSR worker: it renders a GoSolid app's
// dist/ssr.js with the QuickJS engine for an app server that can't link
// cgo, such as one built with CGO_ENABLED=0 for FIPS. The app server
// renders through runtime/ipc's Client.
//
//	gosolid-ssr -bundle dist/ssr.js -socket /run/myapp/ssr.sock
//
// Under systemd socket activation it serves the sockets systemd passes and
// ignores -socket. SIGINT or SIGTERM stops it after the renders in flight
// finish, or after -shutdown-timeout.
//
// A bundle with a large heap, such as one with gosolid-intl data for
// several locales, needs both engine limits raised:
//
//	gosolid-ssr -bundle dist/ssr.js -socket /run/myapp/ssr.sock -memory-limit 64MiB -heap-watermark 48MiB
//
// With -collator, the bundle gets an Intl.Collator, and localeCompare sorts in
// locale order. See package engine/quickjs/collator.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"

	"github.com/lunarhue/gosolid/go/engine/quickjs"
	"github.com/lunarhue/gosolid/go/engine/quickjs/collator"
	"github.com/lunarhue/gosolid/go/runtime/ipc/worker"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	code := run(ctx, os.Args[1:], os.Stderr)
	stop()
	os.Exit(code)
}

// run parses args and runs the worker until ctx ends. It returns the exit
// code: 0 after a clean shutdown, 1 when the worker fails, 2 on a usage
// error.
func run(ctx context.Context, args []string, stderr io.Writer) int {
	fl := flag.NewFlagSet("gosolid-ssr", flag.ContinueOnError)
	fl.SetOutput(stderr)
	limits := quickjs.DefaultLimits()
	memoryLimit, heapWatermark := byteSize(limits.MemoryLimitBytes), byteSize(limits.HeapRecycleWatermarkBytes)
	fl.Var(&memoryLimit, "memory-limit", "most heap one QuickJS engine may use, as a `size` in bytes or with a KiB, MiB or GiB suffix")
	fl.Var(&heapWatermark, "heap-watermark", "most heap an engine may keep after a render and still be reused, as a `size` like -memory-limit's")
	var (
		bundle          = fl.String("bundle", "", "path of the SSR bundle, dist/ssr.js (required)")
		socket          = fl.String("socket", "", "Unix socket path to listen on, unless systemd passes sockets")
		socketMode      = fl.String("socket-mode", "0600", "socket file mode, in octal")
		poolSize        = fl.Int("pool-size", 0, "most QuickJS engines at once (default GOMAXPROCS)")
		fresh           = fl.Bool("fresh-context", false, "give every render a new engine, so no JS state outlives a request")
		useCollator     = fl.Bool("collator", false, "give the bundle an Intl.Collator, so localeCompare sorts in locale order")
		renderTimeout   = fl.Duration("render-timeout", 0, "bound on one render, loaders included (default 5s)")
		shutdownTimeout = fl.Duration("shutdown-timeout", 10*time.Second, "how long renders in flight may run after SIGTERM")
		logLevel        = fl.String("log-level", "info", "debug, info, warn or error")
	)
	if err := fl.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		return 2
	}
	usage := func(msg string) int {
		_, _ = fmt.Fprintln(stderr, "gosolid-ssr:", msg)
		fl.Usage()
		return 2
	}
	if fl.NArg() > 0 {
		return usage("unexpected argument " + strconv.Quote(fl.Arg(0)))
	}
	if *bundle == "" {
		return usage("-bundle is required")
	}
	mode, err := strconv.ParseUint(*socketMode, 8, 32)
	if err != nil || mode > 0o777 {
		return usage("bad -socket-mode " + strconv.Quote(*socketMode))
	}
	var level slog.Level
	if err := level.UnmarshalText([]byte(*logLevel)); err != nil {
		return usage("bad -log-level " + strconv.Quote(*logLevel))
	}
	log := slog.New(slog.NewTextHandler(stderr, &slog.HandlerOptions{Level: level}))

	src, err := os.ReadFile(*bundle)
	if err != nil {
		log.Error("gosolid-ssr: read bundle", "err", err)
		return 1
	}
	var coll quickjs.Collator
	if *useCollator {
		coll = collator.New()
	}
	err = worker.Run(ctx, worker.Config{
		QuickJS: quickjs.Config{
			Bundle:                 src,
			PoolSize:               *poolSize,
			FreshContextPerRequest: *fresh,
			Collator:               coll,
			Limits: quickjs.Limits{
				MemoryLimitBytes:          uint64(memoryLimit),
				RenderTimeout:             *renderTimeout,
				HeapRecycleWatermarkBytes: uint64(heapWatermark),
			},
		},
		Socket:          *socket,
		SocketMode:      fs.FileMode(mode),
		ShutdownTimeout: *shutdownTimeout,
		Logger:          log,
	})
	if err != nil && !errors.Is(err, context.DeadlineExceeded) {
		log.Error("gosolid-ssr: stopped", "err", err)
		return 1
	}
	return 0
}
