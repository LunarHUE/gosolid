package gosolid

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path"
	"strings"
)

// Errors from the validators in this file. Test with errors.Is.
var (
	ErrBadPath        = errors.New("gosolid[GS901]: bad path")
	ErrBadRedirect    = errors.New("gosolid[GS902]: unsafe redirect")
	ErrBodyTooLarge   = errors.New("gosolid[GS903]: body too large")
	ErrJSONTooDeep    = errors.New("gosolid[GS904]: JSON nested too deeply")
	ErrTooManyViews   = errors.New("gosolid[GS905]: too many views")
	errTrailingTokens = errors.New("trailing data after JSON value")
	errDecodePanic    = errors.New("JSON value can't be decoded into its Go type")
)

// guardIngress runs before routing. It rejects oversized URLs and query
// strings and sets headers every reserved path gets. It reports whether the
// request may continue.
func (a *App) guardIngress(w http.ResponseWriter, r *http.Request) bool {
	if r.URL.Path == DataPath || strings.HasPrefix(r.URL.Path, ClientPrefix) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
	}
	uri := r.RequestURI
	if uri == "" {
		uri = r.URL.RequestURI()
	}
	if len(uri) > a.limits.MaxURLLength {
		http.Error(w, http.StatusText(http.StatusRequestURITooLong), http.StatusRequestURITooLong)
		return false
	}
	if tooManyParams(r.URL.RawQuery, a.limits.MaxQueryParams) {
		http.Error(w, "too many query parameters", http.StatusBadRequest)
		return false
	}
	return true
}

// tooManyParams counts the non-empty &- or ;-separated pairs in a raw query
// without allocating, and stops as soon as the count passes max.
func tooManyParams(rawQuery string, maxParams int) bool {
	n := 0
	start := 0
	for i := 0; i <= len(rawQuery); i++ {
		if i < len(rawQuery) && rawQuery[i] != '&' && rawQuery[i] != ';' {
			continue
		}
		if i > start {
			n++
			if n > maxParams {
				return true
			}
		}
		start = i + 1
	}
	return false
}

// parseQuery is [url.ParseQuery], except that a raw ";" is part of the key or
// value it is in, as in URLSearchParams and the router. ParseQuery drops such
// a pair. A pair with a bad percent escape is still dropped, with an error.
func parseQuery(rawQuery string) (url.Values, error) {
	return url.ParseQuery(strings.ReplaceAll(rawQuery, ";", "%3B"))
}

// hasUnsafeByte reports whether s holds a control character (including NUL,
// CR and LF), DEL or a backslash.
func hasUnsafeByte(s string) bool {
	for i := 0; i < len(s); i++ {
		if c := s[i]; c < 0x20 || c == 0x7f || c == '\\' {
			return true
		}
	}
	return false
}

// hasDotDot reports whether a slash-separated path has a ".." segment.
func hasDotDot(p string) bool {
	for seg := range strings.SplitSeq(p, "/") {
		if seg == ".." {
			return true
		}
	}
	return false
}

// ValidatePath checks a URL path from an untrusted source, such as a view
// path or the path parameter of /_data. raw is the escaped form without a
// query or fragment. ValidatePath rejects empty paths, paths not starting
// with "/", scheme-relative paths ("//host"), control characters, DEL,
// backslashes, bad percent-encoding and ".." segments, checking both before
// and after unescaping. It returns the path with "." segments and repeated
// slashes removed and any trailing slash kept.
func ValidatePath(raw string) (string, error) {
	switch {
	case raw == "":
		return "", fmt.Errorf("%w: empty", ErrBadPath)
	case raw[0] != '/':
		return "", fmt.Errorf("%w: %q does not start with /", ErrBadPath, raw)
	case strings.HasPrefix(raw, "//"):
		return "", fmt.Errorf("%w: %q is scheme-relative", ErrBadPath, raw)
	case strings.ContainsAny(raw, "?#"):
		return "", fmt.Errorf("%w: %q has a query or fragment", ErrBadPath, raw)
	case hasUnsafeByte(raw):
		return "", fmt.Errorf("%w: %q has a control character or backslash", ErrBadPath, raw)
	case hasDotDot(raw):
		return "", fmt.Errorf("%w: %q has a .. segment", ErrBadPath, raw)
	}
	dec, err := url.PathUnescape(raw)
	if err != nil {
		return "", fmt.Errorf("%w: %q: %w", ErrBadPath, raw, err)
	}
	if hasUnsafeByte(dec) || hasDotDot(dec) || strings.HasPrefix(dec, "//") {
		return "", fmt.Errorf("%w: %q unescapes to an unsafe path", ErrBadPath, raw)
	}
	clean := path.Clean(raw)
	if strings.HasSuffix(raw, "/") && clean != "/" {
		clean += "/"
	}
	// Cleaning can join an escaped slash to the leading one: "/./%2fevil"
	// becomes "/%2fevil", which unescapes to "//evil".
	if dec, err := url.PathUnescape(clean); err != nil || strings.HasPrefix(dec, "//") {
		return "", fmt.Errorf("%w: %q cleans to a scheme-relative path", ErrBadPath, raw)
	}
	return clean, nil
}

// ValidateViews checks the views a resolver returned: at most
// limits.MaxViewsPerRequest of them, each with a path [ValidatePath] accepts.
func ValidateViews(views []ViewRequest, limits Limits) error {
	limits = limits.withDefaults()
	if len(views) > limits.MaxViewsPerRequest {
		return fmt.Errorf("%w: %d, max %d", ErrTooManyViews, len(views), limits.MaxViewsPerRequest)
	}
	for _, v := range views {
		if _, err := ValidatePath(v.Path); err != nil {
			return fmt.Errorf("view %q: %w", v.Name, err)
		}
	}
	return nil
}

// validateRedirect checks a same-origin redirect target: a path, optionally
// with a query and fragment, that a browser can't read as another origin.
func validateRedirect(location string) error {
	switch {
	case location == "":
		return fmt.Errorf("%w: empty location", ErrBadRedirect)
	case location[0] != '/':
		return fmt.Errorf("%w: %q is not a path starting with /", ErrBadRedirect, location)
	case strings.HasPrefix(location, "//"):
		return fmt.Errorf("%w: %q is scheme-relative", ErrBadRedirect, location)
	case hasUnsafeByte(location):
		// Browsers treat "/\host" like "//host", and CR or LF would split
		// the Location header.
		return fmt.Errorf("%w: %q has a control character or backslash", ErrBadRedirect, location)
	}
	u, err := url.Parse(location)
	if err != nil || u.Scheme != "" || u.Host != "" {
		return fmt.Errorf("%w: %q", ErrBadRedirect, location)
	}
	return nil
}

// validateExternalRedirect checks an off-origin redirect target: an absolute
// http or https URL with a host and no userinfo.
func validateExternalRedirect(rawURL string) error {
	if rawURL == "" || hasUnsafeByte(rawURL) {
		return fmt.Errorf("%w: %q", ErrBadRedirect, rawURL)
	}
	u, err := url.Parse(rawURL)
	if err != nil {
		return fmt.Errorf("%w: %q: %w", ErrBadRedirect, rawURL, err)
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return fmt.Errorf("%w: %q is not http or https", ErrBadRedirect, rawURL)
	}
	if u.Host == "" || u.User != nil {
		return fmt.Errorf("%w: %q needs a host and no userinfo", ErrBadRedirect, rawURL)
	}
	return nil
}

// DecodeStrictJSON decodes one JSON value from r into dst. It reads at most
// limits.MaxBodyBytes, rejects nesting deeper than limits.MaxJSONDepth
// before decoding, and rejects unknown object fields and anything after the
// first value. Zero fields of limits fall back to [DefaultLimits]. A panic
// while decoding into dst becomes an error that leaves out the panic's value.
func DecodeStrictJSON(r io.Reader, dst any, limits Limits) error {
	limits = limits.withDefaults()
	b, err := io.ReadAll(io.LimitReader(r, limits.MaxBodyBytes+1))
	if err != nil {
		return err
	}
	if int64(len(b)) > limits.MaxBodyBytes {
		return fmt.Errorf("%w: max %d bytes", ErrBodyTooLarge, limits.MaxBodyBytes)
	}
	return decodeStrictBytes(b, dst, limits.MaxJSONDepth)
}

func decodeStrictBytes(b []byte, dst any, maxDepth int) error {
	if err := checkJSONDepth(b, maxDepth); err != nil {
		return err
	}
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.DisallowUnknownFields()
	if err := decodeRecover(dec, dst); err != nil {
		return err
	}
	if _, err := dec.Token(); !errors.Is(err, io.EOF) {
		return errTrailingTokens
	}
	return nil
}

// decodeRecover is dec.Decode(dst) with a panic turned into errDecodePanic.
// encoding/json panics on some types, such as a struct that embeds a tagged
// pointer to an unexported struct, and an UnmarshalJSON method can panic too.
func decodeRecover(dec *json.Decoder, dst any) (err error) {
	defer func() {
		if p := recover(); p != nil {
			err = errDecodePanic
		}
	}()
	return dec.Decode(dst)
}

// checkJSONDepth scans b for nesting deeper than maxDepth, skipping string
// contents. It doesn't validate the JSON; the decoder does that afterwards.
func checkJSONDepth(b []byte, maxDepth int) error {
	depth := 0
	inString, escaped := false, false
	for _, c := range b {
		if inString {
			switch {
			case escaped:
				escaped = false
			case c == '\\':
				escaped = true
			case c == '"':
				inString = false
			}
			continue
		}
		switch c {
		case '"':
			inString = true
		case '{', '[':
			depth++
			if depth > maxDepth {
				return fmt.Errorf("%w: max depth %d", ErrJSONTooDeep, maxDepth)
			}
		case '}', ']':
			depth--
		}
	}
	return nil
}

// isInputTooLarge reports whether err says a capability's input was over
// Limits.MaxBodyBytes. The client sent that input, in the URL. A loader that
// gets ErrBodyTooLarge from its own [DecodeStrictJSON] call lacks ErrBadInput
// and fails like any other.
func isInputTooLarge(err error) bool {
	return errors.Is(err, ErrBadInput) && errors.Is(err, ErrBodyTooLarge)
}

// decodeInput decodes a capability input or middleware rule. Empty input
// leaves v at its zero value.
func decodeInput(raw json.RawMessage, v any, limits Limits) error {
	if len(bytes.TrimSpace(raw)) == 0 {
		return nil
	}
	return DecodeStrictJSON(bytes.NewReader(raw), v, limits)
}
