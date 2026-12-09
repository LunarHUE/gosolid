package main

import (
	"encoding/json"
	"net/http"
	"runtime"
)

// Site is what GET /api/site returns.
type Site struct {
	Name      string `json:"name"`
	GoVersion string `json:"goVersion"`
}

// site is the API's one piece of data. Swap it for a database, a queue or
// another service; the handlers and the web UI's backend call this.
func site() Site {
	return Site{Name: "gosolid-app", GoVersion: runtime.Version()}
}

// routes adds the API's endpoints to mux. Nothing here imports GoSolid, so
// the API builds and runs on its own.
func routes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/site", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, site())
	})
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, map[string]string{"status": "ok"})
	})
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(v)
}
