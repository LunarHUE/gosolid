package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"time"
)

// remoteBackend gives the loaders the API's data over HTTP, from the API at
// base.
type remoteBackend struct {
	base string
	http *http.Client
}

// newRemoteBackend returns a backend for the API at base, or at
// http://127.0.0.1:8081 when base is empty.
func newRemoteBackend(base string) *remoteBackend {
	if base == "" {
		base = "http://127.0.0.1:8081"
	}
	return &remoteBackend{base: base, http: &http.Client{Timeout: 10 * time.Second}}
}

func (b *remoteBackend) Site(ctx context.Context) (Site, error) {
	var s Site
	err := b.get(ctx, "/api/site", &s)
	return s, err
}

// get decodes the JSON at path into out. A status other than 2xx is an
// error.
func (b *remoteBackend) get(ctx context.Context, path string, out any) error {
	u, err := url.JoinPath(b.base, path)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "application/json")
	res, err := b.http.Do(req)
	if err != nil {
		return err
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode < 200 || res.StatusCode > 299 {
		return fmt.Errorf("GET %s: %s", u, res.Status)
	}
	return json.NewDecoder(res.Body).Decode(out)
}
