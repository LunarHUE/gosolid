// Package backend is where the fleet's data lives, behind one interface.
//
// The web server never touches the data directly. It sends GraphQL
// requests to a [Backend], which is either an [InProcessBackend] that runs
// them in the same process (one binary, no network hop) or a
// [RemoteBackend] that POSTs them to an API server somewhere else, such as
// cmd/api in dev or a controller on a lab VM.
package backend

import (
	"context"
	"encoding/json"
	"strings"
)

// Backend runs GraphQL requests.
type Backend interface {
	// Query runs req and returns the response's data. When the response
	// has errors, Query returns a *QueryError, along with whatever data
	// came back.
	Query(ctx context.Context, req Request) (json.RawMessage, error)
}

// Request is a GraphQL request, as it goes over HTTP.
type Request struct {
	Query         string         `json:"query"`
	OperationName string         `json:"operationName,omitempty"`
	Variables     map[string]any `json:"variables,omitempty"`
}

// Response is a GraphQL response, as it goes over HTTP.
type Response struct {
	Data   json.RawMessage `json:"data,omitempty"`
	Errors []Error         `json:"errors,omitempty"`
}

// Error is one entry of a response's errors.
type Error struct {
	Message string `json:"message"`
	Path    []any  `json:"path,omitempty"`
}

// QueryError holds the errors of a response that had some.
type QueryError struct {
	Errors []Error
}

func (e *QueryError) Error() string {
	msgs := make([]string, 0, len(e.Errors))
	for _, err := range e.Errors {
		msgs = append(msgs, err.Message)
	}
	return "graphql: " + strings.Join(msgs, "; ")
}
