package gosolid

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httputil"
	"net/url"
	"path"
	"strings"
	"time"
)

// ProxyConfig configures a [WithProxy] rule. The zero value forwards
// requests with their full path through [http.DefaultTransport].
type ProxyConfig struct {
	// StripPrefix removes the rule's prefix from the path before it is
	// joined to the target's: with prefix "/api" and target
	// "http://upstream/v2", /api/users goes to /v2/users. Without it the
	// request goes to /v2/api/users. A request for exactly the prefix goes
	// to the target's path as written: /api to /v2, and /api/ to /v2/.
	StripPrefix bool
	// ModifyRequest runs after the App has set the outbound URL, Host and
	// X-Forwarded-* headers, so it can change any of them: add an
	// Authorization header, drop the browser's Cookie, or set pr.Out.Host
	// to pr.In.Host to keep the client's Host.
	ModifyRequest func(*httputil.ProxyRequest)
	// Transport sends the outbound request. Nil means
	// [http.DefaultTransport].
	Transport http.RoundTripper
	// ErrorHandler answers when the upstream can't be reached or its
	// response can't be copied. Nil logs the error, reports it as
	// [RequestEvent.Err] and answers 502 Bad Gateway. When the client
	// canceled the request, nil neither logs nor reports the error.
	ErrorHandler func(http.ResponseWriter, *http.Request, error)
	// FlushInterval is how often the response body is flushed to the
	// client while it streams. Negative flushes after every write, which
	// server-sent events need. Zero flushes only when the buffer fills, but
	// text/event-stream responses and ones with no Content-Length are
	// always flushed at once, as [httputil.ReverseProxy] does.
	FlushInterval time.Duration
}

// proxyRule is one compiled [WithProxy] rule.
type proxyRule struct {
	// prefix is "/" or a clean path with no trailing slash.
	prefix   string
	reserved bool
	proxy    *httputil.ReverseProxy
}

// matches reports whether clean, an escaped path [ValidatePath] returned
// unchanged, is the prefix or below it.
func (p *proxyRule) matches(clean string) bool {
	if isReservedPath(clean) && !p.reserved {
		return false
	}
	if p.prefix == "/" {
		return true
	}
	return clean == p.prefix || strings.HasPrefix(clean, p.prefix+"/")
}

// WithProxy forwards requests under prefix to the HTTP service at target,
// such as a separate API server, with [httputil.ReverseProxy]:
//
//	gosolid.WithProxy("/api", "http://127.0.0.1:8081", gosolid.ProxyConfig{StripPrefix: true})
//
// prefix is a clean path compared with the escaped request path at segment
// boundaries: "/api" and "/api/" both match /api and /api/users but not
// /apiv2. "/" forwards every path. A rule matches /_data or a /_client/
// path only when its prefix is that path, so the App's data and assets
// stay with the App unless a rule names them.
//
// target is an http or https URL with a host and no userinfo. Its path is
// joined in front of the request's, and its query combined with the
// request's. The outbound request gets Host set to the target's host and
// fresh X-Forwarded-For, X-Forwarded-Host and X-Forwarded-Proto headers;
// any the client sent are dropped. Cookies and Authorization pass through,
// since the upstream is part of the app. Set [ProxyConfig.ModifyRequest]
// to change any of that.
//
// The App's middlewares, data loaders and renderer never see a proxied
// request. Proxied responses stream, and a request the client cancels is
// canceled upstream too.
//
// Proxies run after [WithRedirect] rules and before [WithRewrite] rules,
// in the order they were given; the first match wins, so put a longer
// prefix before a shorter one that covers it. [New] fails when prefix or
// target is invalid, or when more than one ProxyConfig is given.
func WithProxy(prefix, target string, cfg ...ProxyConfig) Option {
	return func(a *App) {
		rule, err := newProxy(a, prefix, target, cfg)
		if err != nil {
			a.fail(fmt.Errorf("gosolid[GS825]: WithProxy(%q, %q): %w", prefix, target, err))
			return
		}
		a.proxies = append(a.proxies, rule)
	}
}

func newProxy(a *App, prefix, rawTarget string, cfgs []ProxyConfig) (*proxyRule, error) {
	if len(cfgs) > 1 {
		return nil, fmt.Errorf("got %d ProxyConfigs, want at most one", len(cfgs))
	}
	var cfg ProxyConfig
	if len(cfgs) == 1 {
		cfg = cfgs[0]
	}
	switch {
	case prefix == "" || prefix[0] != '/':
		return nil, errors.New("prefix must start with /")
	case strings.HasPrefix(prefix, "//"):
		return nil, errors.New("prefix is scheme-relative")
	case strings.ContainsAny(prefix, "?#{}%") || hasUnsafeByte(prefix):
		return nil, errors.New("prefix has a query, fragment, wildcard, escape, control character or backslash")
	}
	trimmed := prefix
	if prefix != "/" {
		trimmed = strings.TrimSuffix(prefix, "/")
	}
	if path.Clean(trimmed) != trimmed {
		return nil, fmt.Errorf("prefix is not clean, want %q", path.Clean(trimmed))
	}
	target, err := url.Parse(rawTarget)
	switch {
	case err != nil:
		return nil, fmt.Errorf("target: %w", err)
	case target.Scheme != "http" && target.Scheme != "https":
		return nil, errors.New("target must be an http or https URL")
	case target.Host == "":
		return nil, errors.New("target has no host")
	case target.User != nil:
		return nil, errors.New("target has userinfo; set credentials in ProxyConfig.ModifyRequest")
	case target.Fragment != "" || hasUnsafeByte(rawTarget):
		return nil, errors.New("target has a fragment or control character")
	}

	rule := &proxyRule{prefix: trimmed, reserved: isReservedPath(trimmed)}
	strip := cfg.StripPrefix && trimmed != "/"
	modify := cfg.ModifyRequest
	rp := &httputil.ReverseProxy{
		Rewrite: func(pr *httputil.ProxyRequest) {
			exact := false
			if strip {
				rest := strings.TrimPrefix(pr.In.URL.EscapedPath(), trimmed)
				exact = rest == ""
				dec, err := url.PathUnescape(rest)
				if err == nil {
					pr.Out.URL.Path, pr.Out.URL.RawPath = dec, rest
				}
			}
			pr.SetURL(target)
			if exact && target.Path != "" {
				// SetURL joins an empty path with a slash the client
				// didn't send.
				pr.Out.URL.Path, pr.Out.URL.RawPath = target.Path, target.RawPath
			}
			pr.SetXForwarded()
			if modify != nil {
				modify(pr)
			}
		},
		Transport:     cfg.Transport,
		FlushInterval: cfg.FlushInterval,
		ErrorHandler:  cfg.ErrorHandler,
	}
	if rp.ErrorHandler == nil {
		rp.ErrorHandler = func(w http.ResponseWriter, r *http.Request, err error) {
			if !errors.Is(r.Context().Err(), context.Canceled) {
				a.logger.WarnContext(r.Context(), "gosolid: proxy upstream failed", "prefix", trimmed, "target", target.Redacted(), "path", r.URL.EscapedPath(), "err", err)
				traceFrom(r.Context()).fail(err)
			}
			http.Error(w, http.StatusText(http.StatusBadGateway), http.StatusBadGateway)
		}
	}
	rule.proxy = rp
	return rule, nil
}
