package backend

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"time"
)

// maxResponse caps how much of an upstream response RemoteBackend reads.
const maxResponse = 4 << 20

// RemoteBackend sends GraphQL requests to an API server over HTTP, as a
// POST of the request's JSON. cmd/api is one such server; [Handler] is
// what it runs.
type RemoteBackend struct {
	endpoint string
	client   *http.Client
}

// NewRemote returns a RemoteBackend that posts to endpoint, such as
// "http://127.0.0.1:8081/graphql". client nil means a client with a 10
// second timeout.
func NewRemote(endpoint string, client *http.Client) (*RemoteBackend, error) {
	u, err := url.Parse(endpoint)
	if err != nil {
		return nil, fmt.Errorf("backend: API URL: %w", err)
	}
	if (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return nil, fmt.Errorf("backend: API URL %q is not an http(s) URL", endpoint)
	}
	if client == nil {
		client = &http.Client{Timeout: 10 * time.Second}
	}
	return &RemoteBackend{endpoint: u.String(), client: client}, nil
}

// Query posts req upstream and decodes the response.
func (b *RemoteBackend) Query(ctx context.Context, req Request) (json.RawMessage, error) {
	body, err := json.Marshal(req)
	if err != nil {
		return nil, err
	}
	hr, err := http.NewRequestWithContext(ctx, http.MethodPost, b.endpoint, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	hr.Header.Set("Content-Type", "application/json")
	hr.Header.Set("Accept", "application/json")
	res, err := b.client.Do(hr)
	if err != nil {
		return nil, fmt.Errorf("backend: %w", err)
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("backend: %s answered %s", b.endpoint, res.Status)
	}
	raw, err := io.ReadAll(io.LimitReader(res.Body, maxResponse+1))
	if err != nil {
		return nil, fmt.Errorf("backend: reading the response: %w", err)
	}
	if len(raw) > maxResponse {
		return nil, errors.New("backend: response is over 4 MiB")
	}
	var resp Response
	if err := json.Unmarshal(raw, &resp); err != nil {
		return nil, fmt.Errorf("backend: decoding the response: %w", err)
	}
	if len(resp.Errors) > 0 {
		return resp.Data, &QueryError{Errors: resp.Errors}
	}
	return resp.Data, nil
}

// maxRequest caps the body Handler reads.
const maxRequest = 1 << 20

// Handler serves GraphQL over HTTP from b: POST a [Request] as JSON, get
// a [Response] back. A request that fails outside GraphQL, such as an
// unreachable upstream, gets a 502 with the error in errors.
func Handler(b Backend) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			w.Header().Set("Allow", http.MethodPost)
			http.Error(w, http.StatusText(http.StatusMethodNotAllowed), http.StatusMethodNotAllowed)
			return
		}
		var req Request
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxRequest)).Decode(&req); err != nil {
			writeResponse(w, http.StatusBadRequest, Response{Errors: []Error{{Message: "bad request body: " + err.Error()}}})
			return
		}
		data, err := b.Query(r.Context(), req)
		var qe *QueryError
		switch {
		case errors.As(err, &qe):
			writeResponse(w, http.StatusOK, Response{Data: data, Errors: qe.Errors})
		case err != nil:
			writeResponse(w, http.StatusBadGateway, Response{Errors: []Error{{Message: err.Error()}}})
		default:
			writeResponse(w, http.StatusOK, Response{Data: data})
		}
	})
}

func writeResponse(w http.ResponseWriter, status int, resp Response) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(resp)
}
