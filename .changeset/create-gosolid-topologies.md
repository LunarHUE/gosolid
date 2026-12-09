---
"@lunarhue/create-gosolid": minor
---

Add `--topology all-in-one|split-api` and a "Server topology" prompt. The monorepo template now has one root `go.mod` (no `go.work`) with `apps/api` and `apps/web`: `all-in-one` serves the JSON API and the web UI from `apps/api` on one port through `webui.New(backend, opts...)`, and `split-api` makes `apps/api` a standalone `net/http` server on `:8081` with no GoSolid imports and `apps/web` a web server that reads from it at `API_URL`. `base` with `split-api` gets an `API_URL` client in `app.go`. Add-ons can ship files from `addons/<name>/`, and the new `--air` add-on runs the standalone API under air for live reload.
