// Command app registers the same endpoints as testApp in codegen_test.go,
// in every style the analyzer supports: inline, through a struct field,
// through a local variable and with a constant name.
package main

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"time"

	"github.com/lunarhue/gosolid/go/codegen/testdata/analyze/models"
	"github.com/lunarhue/gosolid/go/gosolid"
)

// Base holds fields every record has.
type Base struct {
	CreatedAt time.Time `json:"createdAt"`
	Hidden    string    `json:"-"`
}

// Machine is one host in the fleet.
//
// Its fields mirror what the agent reports. A */ in a doc is escaped.
type Machine struct {
	Base
	// ID is the machine's stable identifier.
	ID       string            `json:"id"`
	Hostname string            `json:"hostname"` // fully qualified
	Online   bool              `json:"online"`
	Load     float64           `json:"load,omitempty"`
	Count    int64             `json:"count,string"`
	Tags     []string          `json:"tags"`
	Labels   map[string]string `json:"labels"`
	Owner    *models.Viewer    `json:"owner"`
	Raw      json.RawMessage   `json:"raw"`
	Blob     []byte            `json:"blob"`
	Addr     net.IP            `json:"addr"`
	Children []Machine         `json:"children"`
	Grid     [2][]int          `json:"grid"`
	Odd      string            `json:"odd-name"`
	NoTag    string
	internal string
}

// MachineInput selects a machine.
type MachineInput struct {
	ID string `json:"id"`
}

// AuthRule is what routes put under meta.auth.
type AuthRule struct {
	// Session says whether the route needs a signed-in viewer.
	Session string `json:"session" gosolid:"enum=required|optional|admin"`
}

// AuthCtx is what the auth middleware hands to loaders.
type AuthCtx struct {
	Viewer *models.Viewer `json:"viewer" gosolid:"nonnull=session:required|admin"`
	// Roles are set for admins.
	Roles []string `json:"roles,omitempty" gosolid:"nonnull=session:admin"`
}

// TenantRule picks how a route resolves its tenant.
type TenantRule struct {
	Required bool `json:"required"`
}

// AuditRule says what to record for a route.
type AuditRule struct {
	Action string `json:"action"`
}

// TenantCtx is the resolved tenant.
type TenantCtx struct {
	Slug string `json:"slug"`
}

const graphqlName = "graphql"

// Session is the auth middleware's server value. Loaders read it; the
// client never sees it, so it needs no JSON shape: the channel would fail
// codegen if it were analyzed.
type Session struct {
	Token  string
	Revoke chan struct{}
}

type server struct {
	auth    *gosolid.Middleware[AuthRule, Session, AuthCtx]
	machine *gosolid.Loader[MachineInput, Machine]
}

func newServer() *server {
	return &server{
		auth: gosolid.NewMiddleware(func(context.Context, *http.Request, AuthRule) (Session, AuthCtx, error) {
			return Session{}, AuthCtx{}, nil
		}),
		machine: gosolid.NewLoader(func(context.Context, MachineInput) (Machine, error) {
			return Machine{internal: "x"}, nil
		}),
	}
}

func (s *server) register(app *gosolid.App) {
	app.Handle("machine.get", s.machine)
	app.Handle("fleet.ids", gosolid.NewLoaderNoInput(func(context.Context) ([]string, error) { return nil, nil }))
	gql := gosolid.NewCapability(func(context.Context, struct {
		// Query is the GraphQL document.
		Query     string         `json:"query"`
		Variables map[string]any `json:"variables,omitempty"`
	}) (json.RawMessage, error) {
		return nil, nil
	})
	app.Handle(graphqlName, gql)
	app.Use("auth", s.auth)
	app.Use("tenant", gosolid.NewMiddleware(func(context.Context, *http.Request, TenantRule) (TenantCtx, TenantCtx, error) {
		return TenantCtx{}, TenantCtx{}, nil
	}))
	// audit sends the client nothing, so it gets a rule type and no context.
	app.Use("audit", gosolid.NewMiddleware(func(context.Context, *http.Request, AuditRule) (*Session, gosolid.NoClient, error) {
		return nil, gosolid.NoClient{}, nil
	}))
}

func main() {
	app, err := gosolid.New()
	if err != nil {
		panic(err)
	}
	newServer().register(app)
}
