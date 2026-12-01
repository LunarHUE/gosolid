package backend

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	graphql "github.com/graph-gophers/graphql-go"
)

// Schema is the fleet's GraphQL schema.
const Schema = `
schema {
	query: Query
}

type Query {
	machines: [Machine!]!
	machine(id: ID!): Machine
	alerts: [Alert!]!
	alert(id: ID!): Alert
}

type Machine {
	id: ID!
	hostname: String!
	online: Boolean!
	# Changes every couple of seconds, so polling has something to show.
	cpu: Int!
	alerts: [Alert!]!
}

type Alert {
	id: ID!
	severity: String!
	message: String!
	machine: Machine!
}
`

type machine struct {
	id, hostname string
	online       bool
}

type alert struct {
	id, severity, message, machineID string
}

// The example's whole database.
var (
	machines = func() []machine {
		out := make([]machine, 0, 12)
		for i := 1; i <= 12; i++ {
			out = append(out, machine{
				id:       fmt.Sprintf("m%d", i),
				hostname: fmt.Sprintf("m%d.lab.example", i),
				online:   i%4 != 0,
			})
		}
		return out
	}()
	alerts = []alert{
		{"a1", "critical", "Disk 95% full", "m1"},
		{"a2", "warning", "NTP drift above 200ms", "m1"},
		{"a3", "critical", "Unreachable for 5 minutes", "m4"},
		{"a4", "info", "Kernel update pending reboot", "m6"},
		{"a5", "warning", "Fan speed high", "m9"},
	}
)

// InProcessBackend runs GraphQL requests in the calling process. It is
// what the single production binary uses.
type InProcessBackend struct {
	schema *graphql.Schema
	now    func() time.Time
}

// NewInProcess returns an InProcessBackend over the example's fleet.
// now is the clock the cpu field reads; nil means time.Now.
func NewInProcess(now func() time.Time) *InProcessBackend {
	if now == nil {
		now = time.Now
	}
	b := &InProcessBackend{now: now}
	b.schema = graphql.MustParseSchema(Schema, &queryResolver{b: b}, graphql.MaxDepth(8), graphql.MaxParallelism(4))
	return b
}

// Query runs req against the schema.
func (b *InProcessBackend) Query(ctx context.Context, req Request) (json.RawMessage, error) {
	resp := b.schema.Exec(ctx, req.Query, req.OperationName, req.Variables)
	if len(resp.Errors) == 0 {
		return resp.Data, nil
	}
	qe := &QueryError{Errors: make([]Error, 0, len(resp.Errors))}
	for _, err := range resp.Errors {
		qe.Errors = append(qe.Errors, Error{Message: err.Message, Path: err.Path})
	}
	return resp.Data, qe
}

type queryResolver struct{ b *InProcessBackend }

func (r *queryResolver) Machines() []*machineResolver {
	out := make([]*machineResolver, 0, len(machines))
	for _, m := range machines {
		out = append(out, &machineResolver{b: r.b, m: m})
	}
	return out
}

func (r *queryResolver) Machine(args struct{ ID graphql.ID }) *machineResolver {
	for _, m := range machines {
		if m.id == string(args.ID) {
			return &machineResolver{b: r.b, m: m}
		}
	}
	return nil
}

func (r *queryResolver) Alerts() []*alertResolver {
	out := make([]*alertResolver, 0, len(alerts))
	for _, a := range alerts {
		out = append(out, &alertResolver{b: r.b, a: a})
	}
	return out
}

func (r *queryResolver) Alert(args struct{ ID graphql.ID }) *alertResolver {
	for _, a := range alerts {
		if a.id == string(args.ID) {
			return &alertResolver{b: r.b, a: a}
		}
	}
	return nil
}

type machineResolver struct {
	b *InProcessBackend
	m machine
}

func (r *machineResolver) ID() graphql.ID   { return graphql.ID(r.m.id) }
func (r *machineResolver) Hostname() string { return r.m.hostname }
func (r *machineResolver) Online() bool     { return r.m.online }

// CPU is a made-up load that moves every two seconds. An offline machine
// reads 0.
func (r *machineResolver) CPU() int32 {
	if !r.m.online {
		return 0
	}
	n := int64(0)
	for _, c := range r.m.id {
		n = n*31 + int64(c)
	}
	return int32((n + r.b.now().Unix()/2*7) % 100)
}

func (r *machineResolver) Alerts() []*alertResolver {
	var out []*alertResolver
	for _, a := range alerts {
		if a.machineID == r.m.id {
			out = append(out, &alertResolver{b: r.b, a: a})
		}
	}
	return out
}

type alertResolver struct {
	b *InProcessBackend
	a alert
}

func (r *alertResolver) ID() graphql.ID   { return graphql.ID(r.a.id) }
func (r *alertResolver) Severity() string { return r.a.severity }
func (r *alertResolver) Message() string  { return r.a.message }

func (r *alertResolver) Machine() *machineResolver {
	return (&queryResolver{b: r.b}).Machine(struct{ ID graphql.ID }{graphql.ID(r.a.machineID)})
}
