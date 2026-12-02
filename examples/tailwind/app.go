package main

import (
	"context"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/lunarhue/gosolid/go/gosolid"
)

// Workspace is what the root layout loads once and keeps across navigations.
type Workspace struct {
	Name   string `json:"name"`
	Plan   string `json:"plan"`
	Region string `json:"region"`
}

// Summary counts the projects on the home page.
type Summary struct {
	Total    int `json:"total"`
	Active   int `json:"active"`
	Paused   int `json:"paused"`
	Archived int `json:"archived"`
}

// Item is one project in the workspace.
type Item struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Owner   string `json:"owner"`
	Status  string `json:"status" gosolid:"enum=active|paused|archived"`
	Summary string `json:"summary"`
	// Updated is RFC 3339. The page formats it in the viewer's time zone.
	Updated string `json:"updated"`
}

// ListInput is bound to the /items query: search("q") and search("status").
type ListInput struct {
	Q      string `json:"q"`
	Status string `json:"status"`
}

// ItemInput selects one item.
type ItemInput struct {
	ID string `json:"id"`
}

// Event is one line of an item's activity feed.
type Event struct {
	Who  string `json:"who"`
	What string `json:"what"`
	When string `json:"when"`
}

var items = []Item{
	{"atlas", "Atlas", "Ada", "active", "Customer-facing map tiles and the geocoder in front of them.", "2026-11-28T09:14:00Z"},
	{"beacon", "Beacon", "Grace", "active", "Status page and incident notifications.", "2026-11-27T16:40:00Z"},
	{"cinder", "Cinder", "Linus", "paused", "Log compaction job, waiting on the storage migration.", "2026-11-12T11:02:00Z"},
	{"delta", "Delta", "Barbara", "active", "Billing diff service that reconciles invoices nightly.", "2026-11-30T21:55:00Z"},
	{"ember", "Ember", "Ken", "archived", "The old marketing site, kept for redirects.", "2026-06-03T08:30:00Z"},
	{"fjord", "Fjord", "Margaret", "active", "Search indexer for the docs and the help center.", "2026-11-29T13:20:00Z"},
	{"granite", "Granite", "Dennis", "paused", "Disk benchmarking harness for the new hosts.", "2026-10-21T07:45:00Z"},
	{"harbor", "Harbor", "Radia", "active", "Container registry mirror in every region.", "2026-11-30T10:05:00Z"},
}

func findItem(id string) (Item, bool) {
	i := slices.IndexFunc(items, func(it Item) bool { return it.ID == id })
	if i < 0 {
		return Item{}, false
	}
	return items[i], true
}

func filterItems(in ListInput) []Item {
	q := strings.ToLower(strings.TrimSpace(in.Q))
	out := []Item{}
	for _, it := range items {
		if in.Status != "" && in.Status != "all" && it.Status != in.Status {
			continue
		}
		if q != "" && !strings.Contains(strings.ToLower(it.Name+" "+it.Owner+" "+it.Summary), q) {
			continue
		}
		out = append(out, it)
	}
	return out
}

// register adds the loaders. gosolid gen reads these calls to write
// .gosolid/capabilities.gen.d.ts.
func register(app *gosolid.App, slow time.Duration) {
	app.Handle("workspace.info", gosolid.NewLoaderNoInput(func(context.Context) (Workspace, error) {
		return Workspace{Name: "Acme Platform", Plan: "Team", Region: "eu-west-1"}, nil
	}))
	app.Handle("item.summary", gosolid.NewLoaderNoInput(func(context.Context) (Summary, error) {
		s := Summary{Total: len(items)}
		for _, it := range items {
			switch it.Status {
			case "active":
				s.Active++
			case "paused":
				s.Paused++
			case "archived":
				s.Archived++
			}
		}
		return s, nil
	}))
	app.Handle("item.list", gosolid.NewLoader(func(_ context.Context, in ListInput) ([]Item, error) {
		return filterItems(in), nil
	}))
	app.Handle("item.get", gosolid.NewLoader(func(_ context.Context, in ItemInput) (Item, error) {
		it, ok := findItem(in.ID)
		if !ok {
			return Item{}, gosolid.Status(http.StatusNotFound)
		}
		return it, nil
	}))
	// Slow on purpose: the page's shell streams first and this follows.
	app.Handle("item.activity", gosolid.NewLoader(func(ctx context.Context, in ItemInput) ([]Event, error) {
		it, ok := findItem(in.ID)
		if !ok {
			return nil, gosolid.Status(http.StatusNotFound)
		}
		select {
		case <-time.After(slow):
		case <-ctx.Done():
			return nil, ctx.Err()
		}
		return []Event{
			{Who: it.Owner, What: "deployed " + it.Name + " to production", When: it.Updated},
			{Who: "CI", What: "ran the test suite on main", When: "2026-11-20T12:00:00Z"},
			{Who: it.Owner, What: "opened " + it.Name, When: "2026-01-15T09:00:00Z"},
		}, nil
	}))
}
