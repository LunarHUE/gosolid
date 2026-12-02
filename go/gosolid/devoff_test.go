//go:build !gosolid_dev

package gosolid_test

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/lunarhue/gosolid/go/gosolid"
)

func TestWithDevProxyWithoutDevTag(t *testing.T) {
	app, err := gosolid.New(gosolid.WithDevProxy(""))
	if err != nil {
		t.Fatalf("empty URL: New = %v", err)
	}
	if err := app.NotifyDevServerReady(context.Background()); err != nil {
		t.Errorf("NotifyDevServerReady = %v", err)
	}
	// Nothing forwards to a dev server.
	if rec := serve(t, app, http.MethodGet, "/@fs/etc/passwd"); rec.Code == http.StatusOK {
		t.Errorf("/@fs/ = %d", rec.Code)
	}

	for _, url := range []string{"http://127.0.0.1:5173", "http://localhost:5173", "garbage"} {
		app, err := gosolid.New(gosolid.WithDevProxy(url))
		if err == nil || app != nil {
			t.Fatalf("%s: New = %v, %v; want an error", url, app, err)
		}
		if !strings.Contains(err.Error(), "GS818") || !strings.Contains(err.Error(), "-tags gosolid_dev") {
			t.Errorf("%s: error = %q, want GS818 and the build tag", url, err)
		}
	}
}
