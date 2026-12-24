package main

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/lunarhue/gosolid/go/gosolid"
)

// SessionCookie holds the signed-in viewer's name. It is not signed: this
// is an example, and the point is where the check runs, not how.
const SessionCookie = "basic_session"

// Viewer is the signed-in user.
type Viewer struct {
	// Name is the login, which is also the session cookie's value.
	Name string `json:"name"`
	// Admin viewers may open /admin.
	Admin bool `json:"admin"`
}

// viewers are the accounts the login page offers.
var viewers = map[string]Viewer{
	"ada": {Name: "ada", Admin: true},
	"bob": {Name: "bob"},
}

// AuthRule is what a route puts under meta.auth.
type AuthRule struct {
	// Session says who may open the route: anyone ("optional"), anyone
	// signed in, or only admins.
	Session string `json:"session" gosolid:"enum=optional|required|admin"`
}

// AuthCtx is what the auth middleware hands to loaders and to the route's
// props.context.auth.
type AuthCtx struct {
	Viewer *Viewer `json:"viewer" gosolid:"nonnull=session:required|admin"`
}

// AuditRule is what a route puts under meta.audit.
type AuditRule struct {
	// Area names the part of the site the visit is recorded for.
	Area string `json:"area"`
}

// SiteInfo is what the home page shows.
type SiteInfo struct {
	Name     string `json:"name"`
	Machines int    `json:"machines"`
}

// Machine is one host in the fleet.
type Machine struct {
	ID       string `json:"id"`
	Hostname string `json:"hostname"`
	Online   bool   `json:"online"`
}

// MachineInput selects a machine.
type MachineInput struct {
	ID string `json:"id"`
}

// Metrics are the numbers the slow loader takes its time over.
type Metrics struct {
	CPU    int `json:"cpu"`
	Memory int `json:"memory"`
}

// AdminStats is what only admins see.
type AdminStats struct {
	Viewers int `json:"viewers"`
}

// fleet is the example's whole database.
var fleet = func() []Machine {
	out := make([]Machine, 0, 40)
	for i := 1; i <= 40; i++ {
		out = append(out, Machine{
			ID:       fmt.Sprintf("m%d", i),
			Hostname: fmt.Sprintf("m%d.lab.example", i),
			Online:   i%3 != 0,
		})
	}
	return out
}()

var errNoMachine = errors.New("no such machine")

func findMachine(id string) (Machine, bool) {
	for _, m := range fleet {
		if m.ID == id {
			return m, true
		}
	}
	return Machine{}, false
}

// auth hands loaders the same AuthCtx the page gets. A middleware with
// server-only state, such as a session token, returns that as its first
// value instead: only the second reaches the page.
var auth = gosolid.NewMiddleware(func(ctx context.Context, r *http.Request, rule AuthRule) (AuthCtx, AuthCtx, error) {
	if nonce := gosolid.CSPNonce(ctx); nonce != "" {
		gosolid.ResponseHeader(ctx).Set("Content-Security-Policy", "script-src 'nonce-"+nonce+"' 'strict-dynamic'")
	}
	c, err := authorize(r, rule)
	return c, c, err
})

// audit names the viewer and area in a response header. It reads the viewer
// auth found, so it goes on a layout inside the one that sets auth: Go runs
// the outer layout's middleware first, whatever the two are called.
var audit = gosolid.NewMiddleware(func(ctx context.Context, _ *http.Request, rule AuditRule) (gosolid.NoClient, gosolid.NoClient, error) {
	a, ok := auth.FromContext(ctx)
	if !ok || a.Viewer == nil {
		return gosolid.NoClient{}, gosolid.NoClient{}, errors.New("audit: no viewer; put it inside a layout that requires a session")
	}
	gosolid.ResponseHeader(ctx).Set("X-Audit", rule.Area+":"+a.Viewer.Name)
	return gosolid.NoClient{}, gosolid.NoClient{}, nil
})

func authorize(r *http.Request, rule AuthRule) (AuthCtx, error) {
	viewer, ok := viewerOf(r)
	if !ok && rule.Session == "optional" {
		return AuthCtx{}, nil
	}
	if !ok {
		next := r.URL.Path
		return AuthCtx{}, gosolid.Redirect("/login?next=" + url.QueryEscape(next))
	}
	if rule.Session == "admin" && !viewer.Admin {
		return AuthCtx{}, gosolid.Status(http.StatusForbidden)
	}
	return AuthCtx{Viewer: &viewer}, nil
}

func viewerOf(r *http.Request) (Viewer, bool) {
	c, err := r.Cookie(SessionCookie)
	if err != nil {
		return Viewer{}, false
	}
	v, ok := viewers[c.Value]
	return v, ok
}

// register adds the example's middleware and loaders to app. gosolid gen
// reads these calls to write .gosolid/capabilities.gen.d.ts.
func register(app *gosolid.App, slow time.Duration) {
	app.Use("auth", auth)
	app.Use("audit", audit)

	app.Handle("site.info", gosolid.NewLoaderNoInput(func(context.Context) (SiteInfo, error) {
		return SiteInfo{Name: "GoSolid basic", Machines: len(fleet)}, nil
	}))
	app.Handle("machine.list", gosolid.NewLoaderNoInput(func(context.Context) ([]Machine, error) {
		return fleet, nil
	}))
	app.Handle("machine.get", gosolid.NewLoader(func(_ context.Context, in MachineInput) (Machine, error) {
		m, ok := findMachine(in.ID)
		if !ok {
			return Machine{}, errNoMachine
		}
		return m, nil
	}))
	// The slow loader: the page's shell and the fast loaders stream first,
	// and this one's fragment follows when it's done.
	app.Handle("machine.metrics", gosolid.NewLoader(func(ctx context.Context, in MachineInput) (Metrics, error) {
		select {
		case <-time.After(slow):
		case <-ctx.Done():
			return Metrics{}, ctx.Err()
		}
		n := len(in.ID)
		for _, c := range in.ID {
			n = n*31 + int(c)
		}
		if n < 0 {
			n = -n
		}
		return Metrics{CPU: n % 100, Memory: (n / 100) % 100}, nil
	}))
	app.Handle("admin.stats", gosolid.NewLoaderNoInput(func(context.Context) (AdminStats, error) {
		return AdminStats{Viewers: len(viewers)}, nil
	}))
}

// sessionHandler signs a viewer in or out with a plain form post, then
// redirects to next. It runs outside the app, like any other Go handler.
func sessionHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		http.Error(w, http.StatusText(http.StatusMethodNotAllowed), http.StatusMethodNotAllowed)
		return
	}
	if err := r.ParseForm(); err != nil {
		http.Error(w, http.StatusText(http.StatusBadRequest), http.StatusBadRequest)
		return
	}
	next := r.PostForm.Get("next")
	// Only same-origin paths, so the form can't send the viewer elsewhere.
	if !strings.HasPrefix(next, "/") || strings.HasPrefix(next, "//") || strings.ContainsAny(next, "\\\r\n") {
		next = "/"
	}
	cookie := &http.Cookie{Name: SessionCookie, Path: "/", HttpOnly: true, SameSite: http.SameSiteLaxMode}
	if r.URL.Path == "/auth/logout" {
		cookie.MaxAge = -1
	} else {
		name := r.PostForm.Get("viewer")
		if _, ok := viewers[name]; !ok {
			http.Error(w, "unknown viewer", http.StatusBadRequest)
			return
		}
		cookie.Value = name
	}
	http.SetCookie(w, cookie)
	http.Redirect(w, r, next, http.StatusSeeOther)
}
