//go:build gosolid_dev

package gosolid_test

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/lunarhue/gosolid/go/gosolid"
)

func TestLayoutMiddlewareOrderDev(t *testing.T) {
	vite := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != gosolid.DevRoutesPath {
			http.NotFound(w, r)
			return
		}
		_, _ = w.Write([]byte(orderRoutes))
	}))
	t.Cleanup(vite.Close)
	newOrderApp(t, gosolid.WithDevProxy(vite.URL)).check(t)
}
