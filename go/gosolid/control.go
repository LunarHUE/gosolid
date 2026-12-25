package gosolid

import (
	"errors"
	"fmt"
	"strconv"
)

// ErrBadStatus is returned by [Status] for a code outside 400–599.
var ErrBadStatus = errors.New("gosolid[GS906]: bad status code")

// RedirectError stops a request and sends the client to Location with 302
// Found. On /_data, a same-origin one becomes a redirect control frame and
// an external one fails (see [ExternalRedirect]). Make one with [Redirect]
// or [ExternalRedirect], which check the target; [App.RunMiddleware] checks
// it again, so a hand-built RedirectError can't open a redirect.
type RedirectError struct {
	Location string
	// External is true for an off-origin target made by [ExternalRedirect].
	External bool
}

func (e *RedirectError) Error() string { return "gosolid: redirect to " + e.Location }

func (e *RedirectError) validate() error {
	if e.External {
		return validateExternalRedirect(e.Location)
	}
	return validateRedirect(e.Location)
}

// StatusError stops a request with HTTP status Code. Make one with [Status].
type StatusError struct {
	Code int
}

func (e *StatusError) Error() string { return "gosolid: status " + strconv.Itoa(e.Code) }

// Is matches another *StatusError with the same Code, so
// errors.Is(gosolid.Status(404), gosolid.ErrNotFound) holds.
func (e *StatusError) Is(target error) bool {
	t, ok := target.(*StatusError)
	return ok && t.Code == e.Code
}

func (e *StatusError) validate() error {
	if e.Code < 400 || e.Code > 599 {
		return fmt.Errorf("%w: %d, want 4xx or 5xx", ErrBadStatus, e.Code)
	}
	return nil
}

// Redirect returns a [*RedirectError] for a same-origin path such as
// "/login?next=/x". Middleware returns it, wrapped or not, to send the
// client there:
//
//	return nil, fmt.Errorf("session expired: %w", gosolid.Redirect("/login"))
//
// A target that could leave the origin ("//evil.com", "/\evil.com",
// "https://...", "javascript:...") or that holds a control character gets
// an error wrapping [ErrBadRedirect] instead, which fails the request. Use
// [ExternalRedirect] for intentional off-origin redirects.
func Redirect(path string) error {
	if err := validateRedirect(path); err != nil {
		return err
	}
	return &RedirectError{Location: path}
}

// ExternalRedirect returns a [*RedirectError] to another origin, such as an
// OAuth identity provider. rawURL must be an absolute http or https URL
// with a host, no userinfo and no control characters; anything else gets an
// error wrapping [ErrBadRedirect], as with [Redirect].
//
// Use a full page load and return the redirect before the server sends the
// shell. Return it from middleware or read the loader key outside <Loading>
// or in route.head. Client navigations with <Link> or navigate() cannot
// follow it. A redirect frame on /_data holds
// only same-origin paths, so there an ExternalRedirect from middleware
// becomes status 500 and one from a loader fails its key with
// [ErrCodeLoaderFailed]. Link to such a route with a plain <a>. To guard
// routes that people reach by <Link>, return [Redirect] to a sign-in page on
// this App and put a plain <a> to the identity provider there.
func ExternalRedirect(rawURL string) error {
	if err := validateExternalRedirect(rawURL); err != nil {
		return err
	}
	return &RedirectError{Location: rawURL, External: true}
}

// Status returns a [*StatusError] that stops the request with code, which
// must be 4xx or 5xx. Any other code gets an error wrapping [ErrBadStatus].
func Status(code int) error {
	e := &StatusError{Code: code}
	if err := e.validate(); err != nil {
		return err
	}
	return e
}

// checkControlError re-checks a redirect or status error a middleware
// returned, so one built by hand can't skip the checks in [Redirect] and
// [Status]. Other errors pass through unchanged.
func checkControlError(err error) error {
	var re *RedirectError
	if errors.As(err, &re) {
		if verr := re.validate(); verr != nil {
			return verr
		}
		return err
	}
	var se *StatusError
	if errors.As(err, &se) {
		if verr := se.validate(); verr != nil {
			return verr
		}
	}
	return err
}
