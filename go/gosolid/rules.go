package gosolid

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"path"
	"strings"
)

// pathPattern is a compiled from pattern of [WithRedirect] or [WithRewrite].
type pathPattern struct {
	segs  []patSeg
	names []string
	// reserved is set when the pattern's literal start is /_data or under
	// /_client/, the only way a rule can match those paths.
	reserved bool
}

// patSeg is one slash-separated segment of a pattern: a literal, kept
// unescaped, or a wildcard.
type patSeg struct {
	lit  string
	name string
	rest bool // {name...}, always the last segment
}

// compilePattern parses a from pattern: a clean absolute path whose
// segments are literals, {name} or, as the last one, {name...}.
func compilePattern(raw string) (pathPattern, error) {
	var p pathPattern
	switch {
	case raw == "" || raw[0] != '/':
		return p, fmt.Errorf("pattern %q must start with /", raw)
	case strings.ContainsAny(raw, "?#") || hasUnsafeByte(raw):
		return p, fmt.Errorf("pattern %q has a query, fragment, control character or backslash", raw)
	}
	clean := path.Clean(raw)
	if strings.HasSuffix(raw, "/") && clean != "/" {
		clean += "/"
	}
	if clean != raw {
		return p, fmt.Errorf("pattern %q is not clean, want %q", raw, clean)
	}
	parts := strings.Split(raw[1:], "/")
	seen := map[string]bool{}
	for i, part := range parts {
		if !strings.ContainsAny(part, "{}") {
			lit, err := url.PathUnescape(part)
			if err != nil {
				return p, fmt.Errorf("pattern %q: %w", raw, err)
			}
			p.segs = append(p.segs, patSeg{lit: lit})
			continue
		}
		name, rest, ok := wildcard(part)
		switch {
		case !ok:
			return p, fmt.Errorf("pattern %q: a wildcard must be a whole segment, {name} or {name...}", raw)
		case rest && i != len(parts)-1:
			return p, fmt.Errorf("pattern %q: {%s...} must be the last segment", raw, name)
		case seen[name]:
			return p, fmt.Errorf("pattern %q: wildcard %q appears twice", raw, name)
		}
		seen[name] = true
		p.names = append(p.names, name)
		p.segs = append(p.segs, patSeg{name: name, rest: rest})
	}
	lit, _, _ := strings.Cut(raw, "{")
	p.reserved = isReservedPath(lit)
	return p, nil
}

// wildcard parses a segment of the form {name} or {name...}.
func wildcard(seg string) (name string, rest, ok bool) {
	if len(seg) < 3 || seg[0] != '{' || seg[len(seg)-1] != '}' {
		return "", false, false
	}
	name = seg[1 : len(seg)-1]
	name, rest = strings.CutSuffix(name, "...")
	return name, rest, isIdent(name)
}

// isIdent reports whether s is an ASCII Go identifier.
func isIdent(s string) bool {
	if s == "" {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		letter := c == '_' || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')
		if !letter && (i == 0 || c < '0' || c > '9') {
			return false
		}
	}
	return true
}

// isReservedPath reports whether p, an escaped path, is /_data or a
// /_client/ path.
func isReservedPath(p string) bool {
	return p == DataPath || p == strings.TrimSuffix(ClientPrefix, "/") || strings.HasPrefix(p, ClientPrefix)
}

// match matches p against clean, an escaped path [ValidatePath] returned
// unchanged. The values it returns are escaped, as they appear in clean.
func (p *pathPattern) match(clean string) (map[string]string, bool) {
	if isReservedPath(clean) && !p.reserved {
		return nil, false
	}
	parts := strings.Split(clean[1:], "/")
	var vals map[string]string
	for i, seg := range p.segs {
		if seg.rest {
			if i > len(parts)-1 {
				return nil, false
			}
			vals = setVal(vals, seg.name, strings.Join(parts[i:], "/"))
			return vals, true
		}
		if i >= len(parts) {
			return nil, false
		}
		if seg.name != "" {
			if parts[i] == "" {
				return nil, false
			}
			vals = setVal(vals, seg.name, parts[i])
			continue
		}
		got, err := url.PathUnescape(parts[i])
		if err != nil || got != seg.lit {
			return nil, false
		}
	}
	return vals, len(parts) == len(p.segs)
}

func setVal(m map[string]string, k, v string) map[string]string {
	if m == nil {
		m = map[string]string{}
	}
	m[k] = v
	return m
}

// target is a compiled to argument of [WithRedirect] or [WithRewrite].
type target struct {
	// origin is "scheme://host" for an absolute URL, "" for a path.
	origin string
	scheme string
	host   string
	// tmpl is the path, split around its {name} references: literals at
	// even indexes, names at odd ones.
	tmpl []string
	// query is the raw query after "?", and hasQuery tells "/x?" from "/x".
	query    string
	hasQuery bool
	fragment string // with its "#", or ""
}

// compileTarget parses to against the wildcards of from. external allows
// an absolute http or https URL.
func compileTarget(to string, from pathPattern, external bool) (target, error) {
	var t target
	rest := to
	if before, frag, ok := strings.Cut(rest, "#"); ok {
		rest, t.fragment = before, "#"+frag
	}
	rest, t.query, t.hasQuery = strings.Cut(rest, "?")
	if strings.ContainsAny(t.query+t.fragment, "{}") {
		return t, fmt.Errorf("target %q: {name} is only allowed in the path", to)
	}
	if after, ok := cutScheme(rest); ok {
		if !external {
			return t, fmt.Errorf("target %q must be a path starting with /", to)
		}
		host, p, _ := strings.Cut(after, "/")
		t.origin = rest[:len(rest)-len(after)] + host
		if p != "" || strings.HasSuffix(after, "/") {
			rest = "/" + p
		} else {
			rest = ""
		}
		if strings.ContainsAny(t.origin, "{}") {
			return t, fmt.Errorf("target %q: {name} is only allowed in the path", to)
		}
		if parsed, err := url.Parse(t.origin); err == nil {
			t.scheme = parsed.Scheme
			t.host = parsed.Host
		}
	} else if rest == "" || rest[0] != '/' {
		return t, fmt.Errorf("target %q must be a path starting with /, or an http(s) URL", to)
	}
	known := map[string]bool{}
	for _, n := range from.names {
		known[n] = true
	}
	for {
		lit, after, ok := strings.Cut(rest, "{")
		if strings.Contains(lit, "}") {
			return t, fmt.Errorf("target %q has a } with no {", to)
		}
		t.tmpl = append(t.tmpl, lit)
		if !ok {
			break
		}
		ref, after, ok := strings.Cut(after, "}")
		name := strings.TrimSuffix(ref, "...")
		if !ok || !isIdent(name) {
			return t, fmt.Errorf("target %q: want {name} or {name...}", to)
		}
		if !known[name] {
			return t, fmt.Errorf("target %q: {%s} is not a wildcard of the pattern", to, name)
		}
		t.tmpl = append(t.tmpl, name)
		rest = after
	}
	// Expanding every wildcard to "x" must give a safe target.
	vals := map[string]string{}
	for _, n := range from.names {
		vals[n] = "x"
	}
	if t.origin == "" {
		if _, err := ValidatePath(t.expandPath(vals)); err != nil {
			return t, fmt.Errorf("target %q: %w", to, err)
		}
	}
	if err := t.check(t.build(vals, "")); err != nil {
		return t, fmt.Errorf("target %q: %w", to, err)
	}
	return t, nil
}

// cutScheme strips a leading http:// or https://, ignoring case.
func cutScheme(s string) (string, bool) {
	for _, scheme := range []string{"http://", "https://"} {
		if len(s) >= len(scheme) && strings.EqualFold(s[:len(scheme)], scheme) {
			return s[len(scheme):], true
		}
	}
	return "", false
}

// expandPath fills the path template with vals.
func (t *target) expandPath(vals map[string]string) string {
	var b strings.Builder
	for i, s := range t.tmpl {
		if i%2 == 0 {
			b.WriteString(s)
		} else {
			b.WriteString(vals[s])
		}
	}
	return b.String()
}

// buildSuffix returns path + query + fragment without the origin.
func (t *target) buildSuffix(vals map[string]string, reqQuery string) string {
	s := t.expandPath(vals)
	if q := t.mergeQuery(reqQuery); q != "" {
		s += "?" + q
	}
	return s + t.fragment
}

// build returns the full target for one request.
func (t *target) build(vals map[string]string, reqQuery string) string {
	return t.origin + t.buildSuffix(vals, reqQuery)
}

// mergeQuery combines the target's query with the request's. A target
// without a query keeps the request's as it is, and one ending in a bare
// "?" drops it. Otherwise the target's parameters replace the request's
// under the same names.
func (t *target) mergeQuery(reqQuery string) string {
	switch {
	case !t.hasQuery || reqQuery == "":
		if t.hasQuery {
			return t.query
		}
		return reqQuery
	case t.query == "":
		return ""
	}
	q, _ := parseQuery(reqQuery)
	tq, _ := parseQuery(t.query)
	for k, v := range tq {
		q[k] = v
	}
	return q.Encode()
}

// check validates a built redirect target: a same-origin path, or a URL
// on the target's own origin.
func (t *target) check(loc string) error {
	if t.origin == "" {
		return validateRedirect(loc)
	}
	if err := validateExternalRedirect(loc); err != nil {
		return err
	}
	u, err := url.Parse(loc)
	if err != nil || !strings.EqualFold(u.Scheme+"://"+u.Host, t.origin) {
		return fmt.Errorf("%w: %q leaves %s", ErrBadRedirect, loc, t.origin)
	}
	return nil
}

type redirectRule struct {
	from   pathPattern
	to     target
	status int
}

type rewriteRule struct {
	from pathPattern
	to   target
}

// WithRedirect answers requests whose path matches from with a redirect to
// to and status, which must be 301, 302, 303, 307 or 308. Use 307 or 308
// to keep the method and body of a POST; browsers turn one that gets 301 or
// 302 into a GET.
//
// from is a clean path in GoSolid route syntax: literal segments, {name}
// for one non-empty segment, and {name...} as the last segment for the
// rest of the path. As in routes.json, a trailing slash matches only
// itself, so "/docs" doesn't match "/docs/", and "/docs/{p...}" matches
// "/docs/" and "/docs/a/b" but not "/docs". Literals compare with the
// unescaped request path.
//
// A rule for "/old" alone leaves "/old/" serving the old page, or a 404 if
// no route matches it. The rule doesn't match "/old/", and
// [WithTrailingSlash] skips its usual 308 to a path that a redirect rule
// matches, so the two can't loop. Register both spellings to redirect both:
//
//	gosolid.WithRedirect("/old", "/new", http.StatusFound)
//	gosolid.WithRedirect("/old/", "/new", http.StatusFound)
//
// to is a path starting with "/" or an absolute http or https URL. Its
// path may use the wildcards of from as {name} or {name...}, both of which
// insert the matched text as it was escaped in the request:
//
//	gosolid.WithRedirect("/docs", "/docs/getting-started", http.StatusFound)
//	gosolid.WithRedirect("/old-blog/{slug}", "/blog/{slug}", http.StatusMovedPermanently)
//	gosolid.WithRedirect("/legacy/{path...}", "https://archive.example.com/{path}", http.StatusPermanentRedirect)
//
// The request's query carries over to a target without one. A target with
// a query sets those parameters and keeps the request's others, and a
// target ending in a bare "?" drops the request's query. A fragment in to
// is sent as it is. Wildcards can't appear in the query, the fragment or
// the host.
//
// The App re-checks every target it builds: a same-origin target must
// stay a safe path, with no "//", backslash or control character, and an
// absolute one must keep its scheme and host. A request whose target fails
// gets 400 Bad Request. [New] fails when from, to or status is invalid.
//
// Redirects run before [WithProxy] and [WithRewrite] rules, in the order
// they were given; the first match wins. A rule matches /_data or a path
// under /_client/ only when from starts with that path, so a catch-all
// such as "/{path...}" leaves the App's data and assets alone.
//
// Client navigations skip redirects. <Link> and navigate() match the route
// table in the browser and ask /_data, so a click on an old path shows the
// route that matches it, or the not-found page. Link to the new path, or
// use a plain <a> to load the old one from the server. On a route, return
// [Redirect] from middleware to cover page loads and client navigations.
// A loader can redirect a page load only before the server sends the shell.
// Read its key outside <Loading> or in route.head to make the shell wait.
func WithRedirect(from, to string, status int) Option {
	return func(a *App) {
		rule, err := newRedirect(from, to, status)
		if err != nil {
			a.fail(fmt.Errorf("gosolid[GS823]: WithRedirect(%q, %q, %d): %w", from, to, status, err))
			return
		}
		a.redirects = append(a.redirects, rule)
	}
}

func newRedirect(from, to string, status int) (redirectRule, error) {
	switch status {
	case http.StatusMovedPermanently, http.StatusFound, http.StatusSeeOther,
		http.StatusTemporaryRedirect, http.StatusPermanentRedirect:
	default:
		return redirectRule{}, fmt.Errorf("status %d is not 301, 302, 303, 307 or 308", status)
	}
	pat, err := compilePattern(from)
	if err != nil {
		return redirectRule{}, err
	}
	t, err := compileTarget(to, pat, true)
	if err != nil {
		return redirectRule{}, err
	}
	return redirectRule{from: pat, to: t, status: status}, nil
}

// WithRewrite serves requests whose path matches from as if they were for
// to, without telling the browser. from and to use the syntax of
// [WithRedirect], except that to must be a path on this App:
//
//	gosolid.WithRewrite("/robots.txt", "/robots-prod.txt")
//	gosolid.WithRewrite("/downloads/{file...}", "/files/{file...}")
//
// The App runs the rest of the request, static files and page renders
// included, on a shallow copy of the request whose URL holds the new path
// and query. The query follows the rules of [WithRedirect]. The new path
// must pass [ValidatePath], or the request gets 400 Bad Request.
//
// Rewrites run after [WithRedirect] and [WithProxy] rules, in the order
// they were given. The first match wins and the App rewrites once, so a
// rewritten path never matches another rewrite. Like redirects, a rewrite
// matches /_data or a /_client/ path only when from starts with it.
//
// A rewrite is safe for any static file. A page also hydrates, and there
// the client router reads the browser's URL, not the rewritten one: it takes
// the route, params and query from there, asks /_data for that path when
// the server's data is for another, and never sees the rewrite on a client
// navigation. So rewrite a page only when both URLs match the same route,
// and the page, its layouts and their loaders and middleware give the same
// result for both:
//
//	gosolid.WithRewrite("/robots.txt", "/robots-prod.txt")      // a static file
//	gosolid.WithRewrite("/machines", "/machines?utm_source=qr") // nothing reads utm_source
//
// With /books/[id] and a loader that reads id, a rewrite from
// /books/featured to /books/tide-atlas answers 200 with the book. Then the
// browser loads the book "featured" and shows not-found.tsx. Use
// [WithRedirect] there, or let the loader resolve "featured" itself. A page
// at a path no route matches needs a route of its own.
//
// [New] fails when from or to is invalid.
func WithRewrite(from, to string) Option {
	return func(a *App) {
		rule, err := newRewrite(from, to)
		if err != nil {
			a.fail(fmt.Errorf("gosolid[GS824]: WithRewrite(%q, %q): %w", from, to, err))
			return
		}
		a.rewrites = append(a.rewrites, rule)
	}
}

func newRewrite(from, to string) (rewriteRule, error) {
	pat, err := compilePattern(from)
	if err != nil {
		return rewriteRule{}, err
	}
	if strings.Contains(to, "#") {
		return rewriteRule{}, errors.New("a rewrite target can't have a fragment")
	}
	if strings.HasPrefix(to, DevInternalPrefix) {
		return rewriteRule{}, fmt.Errorf("%s belongs to the dev server", DevInternalPrefix)
	}
	t, err := compileTarget(to, pat, false)
	if err != nil {
		return rewriteRule{}, err
	}
	return rewriteRule{from: pat, to: t}, nil
}

// hasRules reports whether any redirect, proxy or rewrite is set.
func (a *App) hasRules() bool {
	return len(a.redirects)+len(a.proxies)+len(a.rewrites) > 0
}

// applyRules runs the redirect, proxy and rewrite rules on r. It returns
// the request to serve next, or nil when it answered r itself.
func (a *App) applyRules(w http.ResponseWriter, r *http.Request) *http.Request {
	esc := r.URL.EscapedPath()
	clean, err := ValidatePath(esc)
	if err != nil {
		http.Error(w, http.StatusText(http.StatusBadRequest), http.StatusBadRequest)
		return nil
	}
	if clean != esc {
		// The App's ServeMux redirects to the clean path, and the rules
		// see that request.
		return r
	}
	t := traceFrom(r.Context())
	for i := range a.redirects {
		rd := &a.redirects[i]
		vals, ok := rd.from.match(clean)
		if !ok {
			continue
		}
		t.claim(KindHTTP, "")
		suffix := rd.to.buildSuffix(vals, r.URL.RawQuery)
		loc := rd.to.origin + suffix
		if err := checkBuilt(&rd.to, loc); err != nil {
			a.logger.WarnContext(r.Context(), "gosolid: redirect target rejected", "path", clean, "err", err)
			t.fail(err)
			http.Error(w, http.StatusText(http.StatusBadRequest), http.StatusBadRequest)
			return nil
		}
		var dest string
		if rd.to.origin == "" {
			safeLoc := strings.ReplaceAll(suffix, `\`, "/")
			safeURL, err := url.Parse(safeLoc)
			if err != nil || safeURL.Scheme != "" || safeURL.Host != "" || !strings.HasPrefix(safeURL.Path, "/") || strings.HasPrefix(safeURL.Path, "//") {
				if err == nil {
					err = fmt.Errorf("%w: %q is not a same-origin path", ErrBadRedirect, suffix)
				}
				a.logger.WarnContext(r.Context(), "gosolid: redirect target rejected", "path", clean, "err", err)
				t.fail(err)
				http.Error(w, http.StatusText(http.StatusBadRequest), http.StatusBadRequest)
				return nil
			}
			dest = safeURL.RequestURI()
			if safeURL.Fragment != "" {
				dest += "#" + safeURL.EscapedFragment()
			}
		} else {
			switch {
			case suffix == "":
				dest = rd.to.scheme + "://" + rd.to.host
			case suffix[0] == '/':
				dest = rd.to.scheme + "://" + rd.to.host + "/" + suffix[1:]
			case suffix[0] == '?':
				dest = rd.to.scheme + "://" + rd.to.host + "?" + suffix[1:]
			case suffix[0] == '#':
				dest = rd.to.scheme + "://" + rd.to.host + "#" + suffix[1:]
			default:
				err := fmt.Errorf("%w: %q leaves %s", ErrBadRedirect, loc, rd.to.origin)
				a.logger.WarnContext(r.Context(), "gosolid: redirect target rejected", "path", clean, "err", err)
				t.fail(err)
				http.Error(w, http.StatusText(http.StatusBadRequest), http.StatusBadRequest)
				return nil
			}
		}
		if !isValidRedirect(dest, &rd.to) {
			http.Error(w, http.StatusText(http.StatusBadRequest), http.StatusBadRequest)
			return nil
		}
		t.update(func(ev *RequestEvent) { ev.Redirect = dest })
		w.Header().Set("Location", dest)
		w.WriteHeader(rd.status)
		return nil
	}
	for _, p := range a.proxies {
		if p.matches(clean) {
			t.claim(KindHTTP, "")
			p.proxy.ServeHTTP(w, r)
			return nil
		}
	}
	for i := range a.rewrites {
		rw := &a.rewrites[i]
		vals, ok := rw.from.match(clean)
		if !ok {
			continue
		}
		next, err := rewriteRequest(r, rw.to.expandPath(vals), rw.to.mergeQuery(r.URL.RawQuery))
		if err != nil {
			a.logger.WarnContext(r.Context(), "gosolid: rewrite target rejected", "path", clean, "err", err)
			http.Error(w, http.StatusText(http.StatusBadRequest), http.StatusBadRequest)
			return nil
		}
		return next
	}
	return r
}

// isValidRedirect reports whether dest passes all redirect safety checks for t.
func isValidRedirect(dest string, t *target) bool {
	return checkBuilt(t, dest) == nil
}

// checkBuilt validates a redirect target built from request values. A
// same-origin path must also pass [ValidatePath], so an escaped "//" or
// ".." from a wildcard can't sneak through.
func checkBuilt(t *target, loc string) error {
	if t.origin == "" {
		p, _, _ := strings.Cut(loc, "?")
		p, _, _ = strings.Cut(p, "#")
		if _, err := ValidatePath(p); err != nil {
			return fmt.Errorf("%w: %w", ErrBadRedirect, err)
		}
	}
	return t.check(loc)
}

// rewriteRequest returns a shallow copy of r for the escaped path p and the
// raw query q.
func rewriteRequest(r *http.Request, p, q string) (*http.Request, error) {
	clean, err := ValidatePath(p)
	if err != nil {
		return nil, err
	}
	dec, err := url.PathUnescape(clean)
	if err != nil {
		return nil, fmt.Errorf("%w: %w", ErrBadPath, err)
	}
	if strings.HasPrefix(dec, DevInternalPrefix) {
		return nil, fmt.Errorf("%w: %q is reserved for the dev server", ErrBadPath, clean)
	}
	u := *r.URL
	// EscapedPath falls back to encoding Path when RawPath isn't one of
	// its valid encodings, so setting it is always safe.
	u.Path, u.RawPath, u.RawQuery = dec, clean, q
	next := r.WithContext(context.WithValue(r.Context(), rewrittenKey{}, true))
	next.URL = &u
	next.RequestURI = u.RequestURI()
	return next, nil
}
