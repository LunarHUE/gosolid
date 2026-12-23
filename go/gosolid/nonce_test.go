package gosolid_test

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/lunarhue/gosolid/go/gosolid"
)

func TestCSPNonce(t *testing.T) {
	rt := &pageRuntime{}
	plain := mustNew(t, gosolid.WithRuntime(rt))
	getWith(t, plain, "/")
	if rt.got.Nonce != "" {
		t.Fatal("nonce generated without opt-in")
	}
	auto := mustNew(t, gosolid.WithRuntime(rt), gosolid.WithCSPNonce())
	getWith(t, auto, "/")
	first := rt.got.Nonce
	getWith(t, auto, "/")
	if first == "" || rt.got.Nonce == "" || first == rt.got.Nonce {
		t.Fatal("expected a fresh nonce per page")
	}
	for _, app := range []*gosolid.App{plain, auto} {
		ctx := gosolid.ContextWithCSPNonce(t.Context(), "appNonce+/==")
		req := httptest.NewRequestWithContext(ctx, http.MethodGet, "/", http.NoBody)
		rt.got = gosolid.RenderRequest{}
		app.ServeHTTP(httptest.NewRecorder(), req)
		if rt.got.Nonce != gosolid.CSPNonce(ctx) {
			t.Fatal("lost the application nonce")
		}
	}
	for _, invalid := range []string{"", "bad nonce", "bad\"", "abc\n"} {
		ctx := gosolid.ContextWithCSPNonce(t.Context(), invalid)
		rec := httptest.NewRecorder()
		rt.got = gosolid.RenderRequest{}
		auto.ServeHTTP(rec, httptest.NewRequestWithContext(ctx, http.MethodGet, "/", http.NoBody))
		if rec.Code != http.StatusInternalServerError || rt.got.URL != "" {
			t.Fatal("invalid nonce reached the renderer")
		}
	}
}
