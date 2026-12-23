package gosolid

import (
	"fmt"
	"net/http"
	"strings"
)

// TrailingSlash is a policy for the slash at the end of a page's path. See
// [WithTrailingSlash].
type TrailingSlash string

const (
	// TrailingSlashRedirect makes the path without the slash canonical:
	// /machines/ gets a 308 to /machines. It is the default.
	TrailingSlashRedirect TrailingSlash = "redirect"
	// TrailingSlashAlways makes the path with the slash canonical:
	// /machines gets a 308 to /machines/.
	TrailingSlashAlways TrailingSlash = "always"
	// TrailingSlashPreserve serves /machines and /machines/ as they were
	// requested, with no redirect.
	TrailingSlashPreserve TrailingSlash = "preserve"
)

// WithTrailingSlash sets which spelling of a page's path is canonical. The
// default is [TrailingSlashRedirect].
//
// Every policy matches both spellings to the same route with the same
// params. The policy decides what a GET or HEAD of a page answers, and the
// page carries it to the browser, so href(), <Link> and client navigation
// build the same URLs without a setting of their own.
//
// "/" never changes. A path no route matches gets its 404 with no redirect.
// Where /settings and /settings/ are two routes, each keeps its own path.
// "/docs/" for a route at "/docs/{path...}" keeps its slash under every
// policy, and [TrailingSlashAlways] redirects /docs to it unless another
// route matches /docs.
//
// The policy covers pages only. The App never adds or drops a slash on
// /_data, /_client/, a static file, or a request a [WithProxy] or
// [WithRewrite] rule took. Rules match the path as the browser sent it, so
// under [TrailingSlashAlways] write a rule for a page's path with the slash.
// When a [WithRedirect] rule matches the path the policy would redirect to,
// the App serves the page where it is, so the two can't loop.
//
// [New] fails when policy is none of the three.
func WithTrailingSlash(policy TrailingSlash) Option {
	return func(a *App) {
		switch policy {
		case TrailingSlashRedirect, TrailingSlashAlways, TrailingSlashPreserve:
			a.trailingSlash = policy
		default:
			a.fail(fmt.Errorf("gosolid[GS826]: WithTrailingSlash(%q): want %q, %q or %q",
				policy, TrailingSlashRedirect, TrailingSlashAlways, TrailingSlashPreserve))
		}
	}
}

// pagePath returns the canonical spelling of clean, a path [ValidatePath]
// returned, under policy. The client's canonicalPath does the same, and
// contract/trailing-slash.json holds the cases both are tested with.
func (mx *Matcher) pagePath(clean string, policy TrailingSlash) string {
	switch policy {
	case TrailingSlashPreserve:
		return clean
	case TrailingSlashAlways:
		if mx == nil || strings.HasSuffix(clean, "/") {
			return clean
		}
		slashed := clean + "/"
		to, _, err := mx.find(mx.canonical(slashed))
		if err != nil || to < 0 {
			return clean
		}
		// Another route at clean keeps its own path.
		if from, _, err := mx.find(clean); err != nil || (from >= 0 && from != to) {
			return clean
		}
		return slashed
	default:
		return mx.canonical(clean)
	}
}

// redirectSlash answers a page request whose path isn't the canonical
// spelling with a 308 to the one that is, and reports whether it did. It
// leaves a rewritten request alone, since the redirect would show the
// browser the rewrite's target, and a path whose canonical spelling a
// [WithRedirect] rule answers, since that rule may send the browser back here.
func (a *App) redirectSlash(w http.ResponseWriter, r *http.Request, t *requestTrace) bool {
	if r.Context().Value(rewrittenKey{}) != nil {
		return false
	}
	clean, err := ValidatePath(r.URL.EscapedPath())
	if err != nil {
		return false
	}
	dest := a.matcher().pagePath(clean, a.trailingSlash)
	// A catch-all route matches /_data/ too, but /_data isn't its page.
	if dest == clean || isReservedPath(dest) || strings.HasPrefix(dest, DevInternalPrefix) {
		return false
	}
	for i := range a.redirects {
		if _, ok := a.redirects[i].from.match(dest); ok {
			return false
		}
	}
	if r.URL.RawQuery != "" {
		dest += "?" + r.URL.RawQuery
	}
	t.update(func(ev *RequestEvent) { ev.Redirect = dest })
	w.Header().Set("Location", dest)
	w.WriteHeader(http.StatusPermanentRedirect)
	return true
}
