package gosolid

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

// renderWriter passes write deadlines through to the connection, so the
// quickjs runtime can bound each write to a slow client.
func TestRenderWriterSetWriteDeadline(t *testing.T) {
	rec := &renderWriter{w: httptest.NewRecorder(), status: http.StatusOK}
	if err := rec.SetWriteDeadline(time.Now().Add(time.Second)); !errors.Is(err, http.ErrNotSupported) {
		t.Errorf("recorder: err = %v, want http.ErrNotSupported", err)
	}

	got := make(chan error, 1)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		rw := &renderWriter{w: w, status: http.StatusOK}
		err := rw.SetWriteDeadline(time.Now().Add(time.Second))
		if err == nil {
			err = rw.SetWriteDeadline(time.Time{})
		}
		got <- err
	}))
	defer srv.Close()
	req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, srv.URL, http.NoBody)
	if err != nil {
		t.Fatal(err)
	}
	resp, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if err := <-got; err != nil {
		t.Errorf("server connection: %v", err)
	}
}
