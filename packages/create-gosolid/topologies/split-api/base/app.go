package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"runtime"
	"time"

	"github.com/lunarhue/gosolid/go/gosolid"
)

// SiteInfo is what the home page shows.
type SiteInfo struct {
	Name      string `json:"name"`
	GoVersion string `json:"goVersion"`
}

// APIStatus is what the API's /healthz returns.
type APIStatus struct {
	Status string `json:"status"`
}

// register adds the app's capabilities. gosolid gen reads these calls and
// writes their types to .gosolid/capabilities.gen.d.ts, so cap("site.info", {}) in
// a route knows what it returns.
func register(app *gosolid.App) {
	api := newAPIClient(os.Getenv("API_URL"))
	app.Handle("site.info", gosolid.NewLoaderNoInput(func(context.Context) (SiteInfo, error) {
		return SiteInfo{Name: "gosolid-app", GoVersion: runtime.Version()}, nil
	}))
	// A loader that reads your API. A page calls it with cap("api.status", {}).
	app.Handle("api.status", gosolid.NewLoaderNoInput(func(ctx context.Context) (APIStatus, error) {
		var status APIStatus
		err := api.get(ctx, "/healthz", &status)
		return status, err
	}))
}

// apiClient talks to the API this app sits in front of, at API_URL.
type apiClient struct {
	base string
	http *http.Client
}

// newAPIClient returns a client for base, or for http://127.0.0.1:8081 when
// base is empty.
func newAPIClient(base string) *apiClient {
	if base == "" {
		base = "http://127.0.0.1:8081"
	}
	return &apiClient{base: base, http: &http.Client{Timeout: 10 * time.Second}}
}

// get decodes the JSON at path into out. A status other than 2xx is an
// error.
func (c *apiClient) get(ctx context.Context, path string, out any) error {
	u, err := url.JoinPath(c.base, path)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "application/json")
	res, err := c.http.Do(req)
	if err != nil {
		return err
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode < 200 || res.StatusCode > 299 {
		return fmt.Errorf("GET %s: %s", u, res.Status)
	}
	return json.NewDecoder(res.Body).Decode(out)
}
