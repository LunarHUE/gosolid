package solidgo

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"time"
)

// ChainResult is what [App.RunMiddlewareChain] returns when every
// middleware lets the request through.
type ChainResult struct {
	// Ctx carries each middleware's context value, so loaders and later
	// middlewares read it with [Middleware.FromContext].
	Ctx context.Context
	// Context maps each middleware that ran to the value it returned. The
	// runtime serializes it as the route's props.context, so
	// Context["auth"] becomes props.context.auth. It is never nil.
	Context map[string]any
}

// AllowClientMeta declares meta keys that only the client reads, such as
// "peek" for a peek router's AppMeta. [App.RunMiddlewareChain] skips them.
// Any other meta key without a middleware fails the request, so a typo like
// "athu" for "auth" can't quietly turn auth off. A key registered with
// [App.Use] always runs its middleware, allowed here or not.
//
// AllowClientMeta panics on an invalid name.
func (a *App) AllowClientMeta(keys ...string) {
	for _, k := range keys {
		if !validName(k) {
			panic(fmt.Sprintf("solidgo[SG709]: invalid meta key %q", k))
		}
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	for _, k := range keys {
		a.clientMeta[k] = true
	}
}

// RunMiddlewareChain runs the middlewares a matched route asks for, in
// match.MetaOrder: outer layouts first, the page last. Each middleware gets
// a clone of r whose PathValue returns the route's params, the rule from
// match.Meta, and a ctx holding the values of the middlewares before it.
//
// The chain stops at the first error and returns it, wrapped:
//
//   - a [*RedirectError] or [*StatusError] from a middleware, already
//     re-checked, so errors.As finds a safe target or a 4xx/5xx code
//   - [ErrUnknownMiddleware] for a meta key that is neither a registered
//     middleware nor allowed by [App.AllowClientMeta]
//   - [ErrBadInput] for a rule that doesn't decode into the middleware's
//     rule type, or that breaks the app's [Limits]
//   - any other error a middleware returned
//
// Only the first two kinds are safe to show a client.
func (a *App) RunMiddlewareChain(ctx context.Context, r *http.Request, match RouteMatch) (ChainResult, error) {
	res := ChainResult{Ctx: ctx, Context: map[string]any{}}
	if len(match.MetaOrder) == 0 {
		return res, nil
	}
	mr := r.Clone(ctx)
	for name, v := range match.Params {
		mr.SetPathValue(name, v)
	}
	for _, name := range match.MetaOrder {
		a.mu.RLock()
		e, ok := a.middlewares[name]
		client := a.clientMeta[name]
		a.mu.RUnlock()
		if !ok {
			if client {
				continue
			}
			return ChainResult{}, fmt.Errorf("route %q: meta key %q: %w", match.Route.ID, name, ErrUnknownMiddleware)
		}
		start := time.Now()
		v, err := e.run(res.Ctx, name, mr, match.Meta[name], a.limits)
		traceFrom(ctx).step(name, time.Since(start), err)
		if err != nil {
			return ChainResult{}, fmt.Errorf("route %q: %w", match.Route.ID, err)
		}
		res.Ctx = context.WithValue(res.Ctx, e.key, v)
		res.Context[name] = v
	}
	return res, nil
}

// runViewChains runs the middleware chain of each view in matches. Views
// run in order, each starting from the ctx the one before it produced, so
// the returned ctx holds every view's values; when two views run the same
// middleware, loaders see the later view's value. A view whose Matched is
// false runs the chain of the route in its Match, which is the not-found
// route or, without one, nothing. The second result holds each view's
// [ChainResult.Context], in view order.
func (a *App) runViewChains(r *http.Request, matches []ViewMatch) (context.Context, []map[string]any, error) {
	ctx := r.Context()
	contexts := make([]map[string]any, len(matches))
	for i := range matches {
		vm := &matches[i]
		if !vm.Matched && vm.Match.Route.ID == "" {
			contexts[i] = map[string]any{}
			continue
		}
		res, err := a.RunMiddlewareChain(ctx, r, vm.Match)
		if err != nil {
			return nil, nil, fmt.Errorf("view %q: %w", vm.View.Name, err)
		}
		ctx = res.Ctx
		contexts[i] = res.Context
	}
	return ctx, contexts, nil
}

// writeChainError answers a request the middleware chain stopped: 302 for a
// redirect, the code for a status stop, and 500 for anything else, whose
// text goes to the log and not to the client.
func (a *App) writeChainError(w http.ResponseWriter, r *http.Request, err error) {
	var re *RedirectError
	if errors.As(err, &re) {
		http.Redirect(w, r, re.Location, http.StatusFound)
		return
	}
	var se *StatusError
	if errors.As(err, &se) {
		http.Error(w, http.StatusText(se.Code), se.Code)
		return
	}
	a.logger.ErrorContext(r.Context(), "solidgo: middleware chain failed", "path", r.URL.EscapedPath(), "err", err)
	traceFrom(r.Context()).fail(err)
	http.Error(w, http.StatusText(http.StatusInternalServerError), http.StatusInternalServerError)
}
