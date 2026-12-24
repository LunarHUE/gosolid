package main

import (
	"io/fs"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/lunarhue/gosolid/go/engine/quickjs"
	"github.com/lunarhue/gosolid/go/gosolid"
)

// TestLayoutMiddlewareOrder drives the routes.json that vite build wrote.
// The admin layout's audit sorts before the auth of the layout around it,
// and fails the request if it runs first.
func TestLayoutMiddlewareOrder(t *testing.T) {
	if _, err := fs.Stat(dist, "dist/ssr.js"); err != nil {
		t.Skip("dist/ssr.js not built yet; run `vite build && go test ./...`")
	}
	app, err := gosolid.New(
		gosolid.WithDist(dist),
		gosolid.WithRuntimeFactory(quickjs.Factory(quickjs.Config{PoolSize: 1})),
		gosolid.WithLogger(gosolid.LoggerConfig{Handler: slog.DiscardHandler, DisableRequestLogs: true}),
	)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = app.Close() }()
	register(app, 0)

	for _, tc := range []struct {
		viewer string
		code   int
		audit  string
	}{
		{"ada", http.StatusOK, "admin:ada"},
		{"bob", http.StatusForbidden, ""},
		{"", http.StatusFound, ""},
	} {
		r := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/admin", http.NoBody)
		if tc.viewer != "" {
			r.AddCookie(&http.Cookie{Name: SessionCookie, Value: tc.viewer})
		}
		rec := httptest.NewRecorder()
		app.ServeHTTP(rec, r)
		if got := rec.Header().Get("X-Audit"); rec.Code != tc.code || got != tc.audit {
			t.Errorf("viewer %q: %d, X-Audit %q; want %d, %q", tc.viewer, rec.Code, got, tc.code, tc.audit)
		}
	}
}
