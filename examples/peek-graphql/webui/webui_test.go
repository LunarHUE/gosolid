package webui_test

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/lunarhue/gosolid/examples/peek-graphql/backend"
	"github.com/lunarhue/gosolid/examples/peek-graphql/webui"
	"github.com/lunarhue/gosolid/go/gosolid"
)

func TestViews(t *testing.T) {
	for _, tc := range []struct {
		target string
		want   []string // name=path
	}{
		{"/", []string{"page=/"}},
		{"/machines", []string{"page=/machines"}},
		{"/?p=/machines/m1", []string{"page=/", "peek-0=/machines/m1"}},
		{"/?p=%2Fmachines%2Fm1", []string{"page=/", "peek-0=/machines/m1"}},
		{"/alerts?p=/machines/m1&p=/alerts/a1", []string{"page=/alerts", "peek-0=/machines/m1", "peek-1=/alerts/a1"}},
		// A peek supplies its own search separately from the path.
		{"/?p=/machines/m1%3Ftab%3Dlogs", []string{"page=/", "peek-0=/machines/m1?tab=logs"}},
		{"/?p=/a//b/./c", []string{"page=/", "peek-0=/a/b/c"}},
		// Unsafe values stop the stack there.
		{"/?p=//evil.example/x", []string{"page=/"}},
		{"/?p=https://evil.example/", []string{"page=/"}},
		{"/?p=machines/m1", []string{"page=/"}},
		{"/?p=", []string{"page=/"}},
		{"/?p=/machines/../admin", []string{"page=/"}},
		{"/?p=/machines/%2e%2e/admin", []string{"page=/"}},
		{"/?p=/a%5Cb", []string{"page=/"}},
		{"/?p=/a%0Ab", []string{"page=/"}},
		{"/?p=/machines/m1&p=//evil&p=/alerts/a1", []string{"page=/", "peek-0=/machines/m1"}},
		// At most MaxPeeks.
		{"/?p=/a&p=/b&p=/c&p=/d&p=/e", []string{"page=/", "peek-0=/a", "peek-1=/b", "peek-2=/c"}},
	} {
		t.Run(tc.target, func(t *testing.T) {
			views := webui.Views(httptest.NewRequest("GET", tc.target, nil))
			got := make([]string, 0, len(views))
			for _, v := range views {
				target := v.Name + "=" + v.Path
				if v.Name != gosolid.DefaultView {
					if v.Search == nil {
						t.Fatal("peek must supply an independent search")
					}
					if *v.Search != "" {
						target += "?" + *v.Search
					}
				}
				got = append(got, target)
			}
			if !slices.Equal(got, tc.want) {
				t.Fatalf("views = %v, want %v", got, tc.want)
			}
			// What Views returns always gets past GoSolid's own check.
			if err := gosolid.ValidateViews(views, gosolid.DefaultLimits()); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestNewRegistersViewsAndGraphQL(t *testing.T) {
	inProcess := backend.NewInProcess(func() time.Time { return time.Unix(0, 0) })
	srv := httptest.NewServer(backend.Handler(inProcess))
	defer srv.Close()
	remote, err := backend.NewRemote(srv.URL, srv.Client())
	if err != nil {
		t.Fatal(err)
	}
	for name, b := range map[string]backend.Backend{"in-process": inProcess, "remote": remote} {
		t.Run(name, func(t *testing.T) {
			app, err := webui.New(b)
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = app.Close() }()

			views := app.Views(httptest.NewRequest("GET", "/?p=/machines/m2", nil))
			if len(views) != 2 || views[1].Name != "peek-0" || views[1].Path != "/machines/m2" {
				t.Fatalf("views = %v", views)
			}

			caps := app.Capabilities()
			if !slices.ContainsFunc(caps, func(c gosolid.CapabilityInfo) bool { return c.Name == "graphql" }) {
				t.Fatalf("capabilities = %v, want graphql", caps)
			}

			input := `{"query":"query($id: ID!) { machine(id: $id) { hostname } }","id":"m2"}`
			out, err := app.Call(context.Background(), "graphql", json.RawMessage(input))
			if err != nil {
				t.Fatal(err)
			}
			b, err := json.Marshal(out)
			if err != nil {
				t.Fatal(err)
			}
			if string(b) != `{"machine":{"hostname":"m2.lab.example"}}` {
				t.Fatalf("graphql = %s", b)
			}

			if _, err := app.Call(context.Background(), "graphql", json.RawMessage(`{"id":"m2"}`)); err == nil || !strings.Contains(err.Error(), "no query") {
				t.Fatalf("err = %v, want no query", err)
			}
		})
	}
}
