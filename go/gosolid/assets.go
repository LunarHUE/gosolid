package gosolid

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"path"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

// ClientDir is the directory of webFS that /_client/ serves. Files at its
// root and in its subdirectories, other than assets/, dotfiles and
// index.html, are also served from the site root, the way Vite copies
// public/ into it.
const ClientDir = "client"

// viteManifest is the file of [ClientDir] where Vite lists what it generated.
const viteManifest = ".vite/manifest.json"

// Cache-Control values for client assets. A file Vite wrote under assets/
// with a content hash in its name never changes. Anything else, such as an
// entry named client.js or a copy of a public/ file, is revalidated with its
// ETag.
const (
	cacheImmutable  = "public, max-age=31536000, immutable"
	cacheRevalidate = "public, max-age=0, must-revalidate"
)

// minCompressSize is the smallest file gzipped on the fly. Below 1 KiB the
// gzip framing eats most of the saving.
const minCompressSize = 1024

// compressible lists the extensions gzipped on the fly. Images, fonts and
// archives are compressed already, so they're left out.
var compressible = map[string]bool{
	".cjs": true, ".css": true, ".htm": true, ".html": true, ".js": true,
	".json": true, ".map": true, ".mjs": true, ".svg": true, ".txt": true,
	".wasm": true, ".webmanifest": true, ".xml": true,
}

// extraTypes covers extensions the mime package doesn't know on every
// system.
var extraTypes = map[string]string{
	".map":         "application/json",
	".webmanifest": "application/manifest+json",
}

// Content-Encoding values and the ETag suffix each one gets.
const (
	encBrotli = "br"
	encGzip   = "gzip"
)

var etagSuffix = map[string]string{encBrotli: "-br", encGzip: "-gz"}

// errNotFile means the path names a directory or something else that isn't
// a regular file.
var errNotFile = errors.New("not a regular file")

// assetCache holds what serving a file needs beyond its bytes: its hash,
// which pre-compressed siblings it has, and its gzip, computed on first
// use. webFS doesn't change while the app runs, so each file is read once.
type assetCache struct {
	entries sync.Map // full path under webFS -> *assetEntry
}

type assetEntry struct {
	// sum is the unquoted base64url SHA-256 of the file. Every ETag starts
	// with it.
	sum string
	// br and gz are the paths of <file>.br and <file>.gz, "" when absent.
	br, gz string
	// gzippable is set for a compressible type of at least minCompressSize
	// bytes.
	gzippable bool

	gzipOnce sync.Once
	gzipped  []byte // nil when gzip didn't make the file smaller
	gzipErr  error
}

// serveAsset serves /_client/<name> from webFS's client directory.
func (a *App) serveAsset(w http.ResponseWriter, r *http.Request) {
	traceFrom(r.Context()).claim(KindAsset, "")
	if !allowGetHead(w, r) {
		return
	}
	name := strings.TrimPrefix(r.URL.Path, ClientPrefix)
	if a.webFS == nil || name == "" || !fs.ValidPath(name) || hasDotSegment(name) {
		http.NotFound(w, r)
		return
	}
	cache := cacheRevalidate
	if a.hashedFiles[name] {
		cache = cacheImmutable
	}
	a.serveFile(w, r, ClientDir+"/"+name, cache)
}

// serveRoot serves a static file from the client directory when the path
// names one of the files [New] found there, and renders the page otherwise.
// The check is a map lookup, so page requests touch no file.
func (a *App) serveRoot(w http.ResponseWriter, r *http.Request) {
	if (r.Method == http.MethodGet || r.Method == http.MethodHead) && a.rootFiles[r.URL.Path] {
		traceFrom(r.Context()).claim(KindAsset, "")
		a.serveFile(w, r, ClientDir+r.URL.Path, cacheRevalidate)
		return
	}
	a.serveRender(w, r)
}

// hasDotSegment reports whether a slash-separated path has a segment
// starting with ".", such as .gitkeep or .vite/. The client directory's
// dotfiles are build leftovers, not assets.
func hasDotSegment(p string) bool {
	for seg := range strings.SplitSeq(p, "/") {
		if strings.HasPrefix(seg, ".") {
			return true
		}
	}
	return false
}

func allowGetHead(w http.ResponseWriter, r *http.Request) bool {
	if r.Method == http.MethodGet || r.Method == http.MethodHead {
		return true
	}
	w.Header().Set("Allow", "GET, HEAD")
	http.Error(w, http.StatusText(http.StatusMethodNotAllowed), http.StatusMethodNotAllowed)
	return false
}

// serveFile serves the file at full in webFS. The response picks the
// smallest encoding the client accepts: a pre-compressed <file>.br, then
// <file>.gz, then gzip made on the fly for a compressible file of 1 KiB or
// more, then the file itself. Each encoding has its own strong ETag, so a
// matching If-None-Match gets 304, and Vary: Accept-Encoding tells caches
// the body depends on that header. Directories and missing files get 404.
func (a *App) serveFile(w http.ResponseWriter, r *http.Request, full, cacheControl string) {
	e, err := a.assets.entry(a.webFS, full)
	if errors.Is(err, fs.ErrNotExist) || errors.Is(err, errNotFile) {
		http.NotFound(w, r)
		return
	}
	if err != nil {
		a.logger.ErrorContext(r.Context(), "gosolid: reading client asset", "path", full, "err", err)
		http.Error(w, http.StatusText(http.StatusInternalServerError), http.StatusInternalServerError)
		return
	}
	h := w.Header()
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Cache-Control", cacheControl)
	h.Add("Vary", "Accept-Encoding")
	if ctype := contentType(full); ctype != "" {
		h.Set("Content-Type", ctype)
	}

	if err := a.serveEncoded(w, r, e, full); err != nil {
		a.logger.ErrorContext(r.Context(), "gosolid: reading client asset", "path", full, "err", err)
		http.Error(w, http.StatusText(http.StatusInternalServerError), http.StatusInternalServerError)
		return
	}
}

// serveEncoded writes the representation of the file at full that
// Accept-Encoding picks. An error means nothing was written.
func (a *App) serveEncoded(w http.ResponseWriter, r *http.Request, e *assetEntry, full string) error {
	accept := r.Header.Get("Accept-Encoding")
	switch {
	case e.br != "" && acceptsEncoding(accept, encBrotli):
		return a.serveStored(w, r, e, e.br, encBrotli)
	case e.gz != "" && acceptsEncoding(accept, encGzip):
		return a.serveStored(w, r, e, e.gz, encGzip)
	case e.gzippable && acceptsEncoding(accept, encGzip):
		gz, err := e.gzip(a.webFS, full)
		if err != nil {
			return err
		}
		if gz != nil {
			serveBody(w, r, e, encGzip, bytes.NewReader(gz))
			return nil
		}
	}
	return a.serveStored(w, r, e, full, "")
}

// serveStored serves the file at name in webFS as e's representation in
// encoding, "" for the file itself.
func (a *App) serveStored(w http.ResponseWriter, r *http.Request, e *assetEntry, name, encoding string) error {
	f, err := a.webFS.Open(name)
	if err != nil {
		return err
	}
	defer func() { _ = f.Close() }()
	body, ok := f.(io.ReadSeeker)
	if !ok {
		b, err := io.ReadAll(f)
		if err != nil {
			return err
		}
		body = bytes.NewReader(b)
	}
	serveBody(w, r, e, encoding, body)
	return nil
}

// serveBody writes body with the ETag and Content-Encoding for encoding.
// ServeContent answers If-None-Match with 304 and handles HEAD and Range.
// A zero modtime keeps it from sending Last-Modified, which an embedded FS
// would report as the zero time anyway.
func serveBody(w http.ResponseWriter, r *http.Request, e *assetEntry, encoding string, body io.ReadSeeker) {
	h := w.Header()
	h.Set("ETag", `"`+e.sum+etagSuffix[encoding]+`"`)
	if encoding != "" {
		h.Set("Content-Encoding", encoding)
		// ServeContent would sniff the compressed bytes for a type.
		if h.Get("Content-Type") == "" {
			h.Set("Content-Type", "application/octet-stream")
		}
	}
	http.ServeContent(w, r, "", time.Time{}, body)
}

// contentType returns the media type for name's extension, "" when it's
// unknown.
func contentType(name string) string {
	ext := strings.ToLower(path.Ext(name))
	if t, ok := extraTypes[ext]; ok {
		return t
	}
	return mime.TypeByExtension(ext)
}

// isCompressed reports whether name is itself a pre-compressed sibling.
func isCompressed(name string) bool {
	return strings.HasSuffix(name, ".br") || strings.HasSuffix(name, ".gz")
}

// entry returns the cache entry for the file at full, reading and hashing
// the file the first time it's asked for.
func (c *assetCache) entry(fsys fs.FS, full string) (*assetEntry, error) {
	if v, ok := c.entries.Load(full); ok {
		if e, ok := v.(*assetEntry); ok {
			return e, nil
		}
	}
	b, err := readFile(fsys, full)
	if err != nil {
		return nil, err
	}
	sum := sha256.Sum256(b)
	e := &assetEntry{
		sum:       base64.RawURLEncoding.EncodeToString(sum[:]),
		gzippable: len(b) >= minCompressSize && compressible[strings.ToLower(path.Ext(full))],
	}
	if !isCompressed(full) {
		if isFile(fsys, full+".br") {
			e.br = full + ".br"
		}
		if isFile(fsys, full+".gz") {
			e.gz = full + ".gz"
		}
	}
	v, _ := c.entries.LoadOrStore(full, e)
	if stored, ok := v.(*assetEntry); ok {
		return stored, nil
	}
	return e, nil
}

// gzip returns the file at full gzipped, computing it once. It returns nil
// when gzip doesn't make the file smaller.
func (e *assetEntry) gzip(fsys fs.FS, full string) ([]byte, error) {
	e.gzipOnce.Do(func() {
		b, err := readFile(fsys, full)
		if err != nil {
			e.gzipErr = err
			return
		}
		var buf bytes.Buffer
		zw, err := gzip.NewWriterLevel(&buf, gzip.BestCompression)
		if err != nil {
			e.gzipErr = err
			return
		}
		if _, err := zw.Write(b); err != nil {
			e.gzipErr = err
			return
		}
		if err := zw.Close(); err != nil {
			e.gzipErr = err
			return
		}
		if buf.Len() < len(b) {
			e.gzipped = buf.Bytes()
		}
	})
	return e.gzipped, e.gzipErr
}

// readFile reads the regular file at name.
func readFile(fsys fs.FS, name string) ([]byte, error) {
	f, err := fsys.Open(name)
	if err != nil {
		return nil, err
	}
	defer func() { _ = f.Close() }()
	info, err := f.Stat()
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, fmt.Errorf("%s: %w", name, errNotFile)
	}
	return io.ReadAll(f)
}

func isFile(fsys fs.FS, name string) bool {
	info, err := fs.Stat(fsys, name)
	return err == nil && info.Mode().IsRegular()
}

// acceptsEncoding reports whether an Accept-Encoding header value allows
// encoding: listed with a nonzero q, or covered by "*" when not listed.
// "x-gzip" counts as gzip.
func acceptsEncoding(header, encoding string) bool {
	listed, star := -1.0, -1.0
	for part := range strings.SplitSeq(header, ",") {
		token, params, _ := strings.Cut(part, ";")
		token = strings.ToLower(strings.TrimSpace(token))
		q := 1.0
		for p := range strings.SplitSeq(params, ";") {
			k, v, ok := strings.Cut(strings.TrimSpace(p), "=")
			if !ok || !strings.EqualFold(strings.TrimSpace(k), "q") {
				continue
			}
			f, err := strconv.ParseFloat(strings.TrimSpace(v), 64)
			if err != nil {
				f = 0
			}
			q = f
		}
		switch {
		case token == encoding, encoding == encGzip && token == "x-gzip":
			listed = max(listed, q)
		case token == "*":
			star = max(star, q)
		}
	}
	if listed >= 0 {
		return listed > 0
	}
	return star > 0
}

// hashedFiles lists the files under assets/ in webFS's client directory whose
// names hold a hash of their content, for [App.serveAsset]. Vite copies
// public/assets/ there too, under names that can look hashed, so only files in
// its manifest count. The list is empty without a manifest Go can read, and
// then every asset is revalidated.
func hashedFiles(webFS fs.FS) map[string]bool {
	files := map[string]bool{}
	b, err := fs.ReadFile(webFS, ClientDir+"/"+viteManifest)
	if err != nil {
		return files
	}
	var manifest map[string]struct {
		File   string   `json:"file"`
		Name   string   `json:"name"`
		Src    string   `json:"src"`
		CSS    []string `json:"css"`
		Assets []string `json:"assets"`
	}
	if json.Unmarshal(b, &manifest) != nil {
		return files
	}
	// An app can configure output names without a hash, which leaves a file
	// the name of its source or chunk.
	plain := map[string]bool{}
	for _, c := range manifest {
		plain[path.Base(c.Name)] = true
		plain[stem(c.Src)] = true
	}
	add := func(names ...string) {
		for _, name := range names {
			if s := stem(name); strings.HasPrefix(name, "assets/") && !plain[s] && hashSuffix.MatchString(s) {
				files[name] = true
			}
		}
	}
	for _, c := range manifest {
		add(c.File)
		add(c.CSS...)
		add(c.Assets...)
	}
	return files
}

// hashSuffix matches a file name, less its extension, that ends in a hash:
// the 8 base64url characters Vite writes by default, or a longer run of
// letters and digits.
var hashSuffix = regexp.MustCompile(`(^|[-._])([A-Za-z0-9_-]{8}|[A-Za-z0-9]{9,})$`)

// stem returns the last element of p without its extension.
func stem(p string) string {
	base := path.Base(p)
	return strings.TrimSuffix(base, path.Ext(base))
}

// rootFiles lists the URL paths of the files in webFS's client directory
// that the site root serves, for [App.serveRoot]. It leaves out assets/,
// .vite/ and other dot entries, index.html, a .br or .gz next to the file
// it compresses, and any path a route without params matches exactly, so
// a static route such as /about always renders. A route with params, such
// as /{slug}, doesn't hide a file.
func rootFiles(webFS fs.FS, mx *Matcher) map[string]bool {
	files := map[string]bool{}
	if !isDir(webFS, ClientDir) {
		return files
	}
	_ = fs.WalkDir(webFS, ClientDir, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if p == ClientDir {
			return nil
		}
		rel := strings.TrimPrefix(p, ClientDir+"/")
		if strings.HasPrefix(d.Name(), ".") || rel == "assets" {
			if d.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		if !d.Type().IsRegular() || rel == "index.html" {
			return nil
		}
		if isCompressed(rel) && isFile(webFS, p[:len(p)-len(path.Ext(p))]) {
			return nil
		}
		urlPath := "/" + rel
		// Match rejects an unsafe path, and such a file isn't served.
		if m, ok, err := mx.Match(urlPath); err == nil && (!ok || len(m.Route.Params) > 0) {
			files[urlPath] = true
		}
		return nil
	})
	return files
}

func isDir(fsys fs.FS, name string) bool {
	info, err := fs.Stat(fsys, name)
	return err == nil && info.IsDir()
}
