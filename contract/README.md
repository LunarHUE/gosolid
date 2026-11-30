# Contract fixtures

Go and TypeScript both read these files in their tests. `go test` checks that the server emits and accepts them, and `vitest` checks them against the types in `@lunarhue/solidgo`. Change a fixture and both suites have to pass again.

## routes.json

The route table the Vite plugin writes to `dist/routes.json` and the Go server embeds.

- `version` is `1`. A server refuses a table with any other version.
- `routes` lists each page route.
  - `id` is unique and stable across builds.
  - `path` uses Go `net/http` pattern syntax, so `/machines/{id}` matches `/machines/m1` with `id` set to `m1`.
  - `params` names every `{param}` in `path`, in order.
  - `module` is the page file, relative to the app root.
  - `layouts` lists the layout files that wrap the page, outermost first.
  - `meta` maps a middleware name to the rule the route gives it. The server runs those middlewares before any data or rendering.
  - `data` maps a key to the capability that loads it. In `input`, `{ "$param": "id" }` stands for the matched `id` param and any other JSON value is passed through as it is.

## data-stream.ndjson

One response from `GET /_data?path=/machines/m1`, one JSON object per line.

1. `match` comes first. It carries the server's build ID, the matched route and its params. A client whose build ID differs reloads the page instead of rendering.
2. `data` arrives once per key in the route's `data`, in the order the loaders finish. `ok: true` carries `data`, and `ok: false` carries `error` with a `message`.
3. `done` ends the stream. A stream that closes without it was cut off.
