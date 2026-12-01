package solidgo

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"io"
	"io/fs"
	"net/http"
	"strings"
	"sync"
	"time"
)

// ClientDir is the directory of webFS that /_client/ serves.
const ClientDir = "client"

// Cache-Control values for client assets. Vite writes content-hashed
// files under assets/, so those never change; anything else, such as an
// entry named client.js, is revalidated with its ETag.
const (
	cacheImmutable  = "public, max-age=31536000, immutable"
	cacheRevalidate = "public, max-age=0, must-revalidate"
)

// assetCache maps a file's path under the client directory to its ETag.
// webFS doesn't change while the app runs, so each file is hashed once.
type assetCache struct {
	etags sync.Map // string -> string
}

// serveAsset serves /_client/<name> from webFS's client directory. Every
// response carries a strong ETag (SHA-256 of the bytes), so a matching
// If-None-Match gets 304. Directories and unsafe names get 404.
func (a *App) serveAsset(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, http.StatusText(http.StatusMethodNotAllowed), http.StatusMethodNotAllowed)
		return
	}
	name := strings.TrimPrefix(r.URL.Path, ClientPrefix)
	if a.webFS == nil || name == "" || !fs.ValidPath(name) {
		http.NotFound(w, r)
		return
	}
	full := ClientDir + "/" + name
	f, err := a.webFS.Open(full)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer func() { _ = f.Close() }()
	info, err := f.Stat()
	if err != nil || info.IsDir() {
		http.NotFound(w, r)
		return
	}

	content, etag, err := a.assets.load(full, f)
	if err != nil {
		a.logger.ErrorContext(r.Context(), "solidgo: reading client asset", "name", name, "err", err)
		http.Error(w, http.StatusText(http.StatusInternalServerError), http.StatusInternalServerError)
		return
	}
	h := w.Header()
	h.Set("ETag", etag)
	h.Set("X-Content-Type-Options", "nosniff")
	if strings.HasPrefix(name, "assets/") {
		h.Set("Cache-Control", cacheImmutable)
	} else {
		h.Set("Cache-Control", cacheRevalidate)
	}
	// ServeContent answers If-None-Match with 304 and handles HEAD and
	// Range. A zero modtime keeps it from sending Last-Modified, which an
	// embedded FS would report as the zero time anyway.
	http.ServeContent(w, r, name, time.Time{}, content)
}

// load returns f's content as a ReadSeeker and its ETag, hashing the file
// the first time it's asked for.
func (c *assetCache) load(key string, f fs.File) (io.ReadSeeker, string, error) {
	var etag string
	if v, ok := c.etags.Load(key); ok {
		etag, _ = v.(string)
	}
	if rs, ok := f.(io.ReadSeeker); ok && etag != "" {
		return rs, etag, nil
	}
	b, err := io.ReadAll(f)
	if err != nil {
		return nil, "", err
	}
	if etag == "" {
		sum := sha256.Sum256(b)
		etag = `"` + base64.RawURLEncoding.EncodeToString(sum[:]) + `"`
		c.etags.Store(key, etag)
	}
	return bytes.NewReader(b), etag, nil
}
