package main

import (
	"context"
	"fmt"
	"io/fs"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/lunarhue/gosolid/go/engine/quickjs"
	"github.com/lunarhue/gosolid/go/gosolid"
	"github.com/lunarhue/gosolid/go/runtime/ipc"
)

var scriptTag = regexp.MustCompile(`(?i)<script\b[^>]*>`)

// TestCSPNonce renders the built app with both runtimes. Overlapping
// requests must each see only their own nonce, on every script.
func TestCSPNonce(t *testing.T) {
	bundle, err := fs.ReadFile(dist, "dist/ssr.js")
	if err != nil {
		t.Skip("dist/ssr.js not built yet; run `vite build && go test ./...`")
	}
	t.Run("in process", func(t *testing.T) {
		testNonces(t, gosolid.WithRuntimeFactory(quickjs.Factory(quickjs.Config{PoolSize: 2})))
	})
	t.Run("ipc", func(t *testing.T) {
		testNonces(t, gosolid.WithRuntime(ipcRuntime(t, bundle)))
	})
}

func testNonces(t *testing.T, runtime gosolid.Option) {
	app, err := gosolid.New(
		gosolid.WithDist(dist),
		runtime,
		gosolid.WithLogger(gosolid.LoggerConfig{Handler: slog.DiscardHandler, DisableRequestLogs: true}),
	)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = app.Close() })
	register(app, 10*time.Millisecond)

	var wg sync.WaitGroup
	for i := range 4 {
		wg.Go(func() {
			nonce := fmt.Sprintf("nonce%d+/==", i)
			rec := getMachine(gosolid.ContextWithCSPNonce(t.Context(), nonce), app)
			if policy := rec.Header().Get("Content-Security-Policy"); !strings.Contains(policy, "'nonce-"+nonce+"'") {
				t.Errorf("policy %q lacks nonce %q", policy, nonce)
			}
			scripts := scriptTag.FindAllString(rec.Body.String(), -1)
			// The bootstrap, the entry and the streamed metrics.
			if rec.Code != http.StatusOK || len(scripts) < 3 {
				t.Errorf("status %d with %d scripts", rec.Code, len(scripts))
			}
			for _, script := range scripts {
				if !strings.Contains(script, `nonce="`+nonce+`"`) {
					t.Errorf("%s lacks nonce %q", script, nonce)
				}
			}
		})
	}
	wg.Wait()

	rec := getMachine(t.Context(), app)
	if rec.Code != http.StatusOK || strings.Contains(rec.Body.String(), "nonce=") {
		t.Errorf("status %d, or a nonce nobody supplied", rec.Code)
	}
}

func getMachine(ctx context.Context, app http.Handler) *httptest.ResponseRecorder {
	req := httptest.NewRequestWithContext(ctx, http.MethodGet, "/machines/m1", http.NoBody)
	req.AddCookie(&http.Cookie{Name: SessionCookie, Value: "ada"})
	rec := httptest.NewRecorder()
	app.ServeHTTP(rec, req)
	return rec
}

// ipcRuntime serves the bundle on a Unix socket and returns a client for it.
func ipcRuntime(t *testing.T, bundle []byte) gosolid.Runtime {
	t.Helper()
	log := slog.New(slog.DiscardHandler)
	engine, err := quickjs.New(quickjs.Config{Bundle: bundle, PoolSize: 2, Logger: log})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = engine.Close() })
	// t.TempDir can exceed the length limit of a socket path.
	dir, err := os.MkdirTemp("", "basic")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	sock := filepath.Join(dir, "ssr.sock")
	listener, err := ipc.Listen(t.Context(), sock, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	server := ipc.NewServer(engine, ipc.ServerConfig{Logger: log})
	go func() { _ = server.Serve(listener) }()
	t.Cleanup(func() { _ = server.Close() })
	client, err := ipc.NewClient(ipc.ClientConfig{Socket: sock})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = client.Close() })
	return client
}
