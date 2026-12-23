package gosolid

import (
	"context"
	"crypto/rand"
	"regexp"
)

type nonceKey struct{}

// WithCSPNonce generates a fresh nonce for each page render unless the
// request already carries one from [ContextWithCSPNonce]. The application
// sets its own Content-Security-Policy header using [CSPNonce].
func WithCSPNonce() Option {
	return func(a *App) { a.generateNonce = true }
}

// ContextWithCSPNonce supplies the nonce chosen by the application's HTTP
// middleware. Use a fresh, unpredictable base64 value for every response.
// An empty or invalid value answers 500 before middleware or the runtime runs,
// so call this only when there is a nonce.
func ContextWithCSPNonce(ctx context.Context, nonce string) context.Context {
	return context.WithValue(ctx, nonceKey{}, nonce)
}

// CSPNonce returns the page's nonce, or "" when none was configured.
func CSPNonce(ctx context.Context) string {
	nonce, _ := ctx.Value(nonceKey{}).(string)
	return nonce
}

var nonceValue = regexp.MustCompile(`^[A-Za-z0-9+/_-]+={0,2}$`)

func (a *App) renderNonce(ctx context.Context) (context.Context, bool) {
	if nonce, ok := ctx.Value(nonceKey{}).(string); ok {
		return ctx, nonceValue.MatchString(nonce)
	}
	if a.generateNonce {
		ctx = ContextWithCSPNonce(ctx, rand.Text())
	}
	return ctx, true
}
