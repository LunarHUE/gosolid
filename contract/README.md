# Contract fixtures

Go and TypeScript both read these files in their tests. `go test` (`TestSharedContract`) parses every `*.ndjson` stream and `routes.json` with the server's strict decoders, and `vitest` checks the same files against Valibot schemas typed as the `@lunarhue/gosolid` types. Change a fixture, or the shapes on either side, and both suites have to pass again.

## routes.json

The route table the Vite plugin writes to `dist/routes.json` and the Go server embeds.

- `version` is `1`. A server refuses a table with any other version.
- `routes` lists each page route.
  - `id` is unique and stable across builds.
    The route with id `not-found` is the fallback for paths no other route matches. The server never matches it by its `path`, and its `data` inputs can't use `$param`.
  - `path` uses Go `net/http` pattern syntax, so `/machines/{id}` matches `/machines/m1` with `id` set to `m1`.
    One difference: a path ending in `/` matches only itself, as if it ended in `{$}`. So `/` is the index page, not a catch-all, and `/docs/{path...}` is how a route takes every path under `/docs/`. Matching is exact, so `/machines/m1/` does not match `/machines/{id}`. Two routes that `net/http` would call conflicting make the whole table invalid.
  - `params` names every `{param}` in `path`, in order.
  - `optionalSplat`, when `true`, marks an optional catch-all route, the file route `[[...name]]`. Its `path` ends in `{name...}`, and it also matches `path` without that segment, with the param set to `""`: `/docs/{slug...}` matches `/docs` as well as `/docs/` and `/docs/a/b`, and `/{slug...}` matches `/`. The field is left out for every other route, so tables without optional catch-alls look as they always did. Conflicts count both paths, so a `/docs` route beside an optional `/docs/{slug...}` makes the table invalid.
  - `module` is the page file, relative to the app root.
  - `layouts` lists the layout files that wrap the page, outermost first.
  - `meta` maps a middleware name to the rule the route gives it. The server runs those middlewares before any data or rendering.
    The table merges the meta of the route's layouts into it. The order of its keys matters: the outermost layout's come first and the page's last, alphabetical within one level, and a key an inner level overrides keeps its first place. The server runs the middlewares in that order. A route without layouts has one level, and the server sorts its keys itself.
    Ship the file as the plugin wrote it. Decoding and re-encoding it can lose the order: Go's `encoding/json` sorts map keys, and `gosolid.ParseRouteManifest` followed by `gosolid.NewMatcher` runs `meta` alphabetically. Only the App, through `WithDist` or the dev proxy, reads the order from the bytes.
    `@lunarhue/gosolid-vite` 0.3.0 and older wrote one level's keys in source order, and the server follows that order on a route with layouts. Rebuild `dist` with the matching plugin when you upgrade the Go module.
  - `data` maps a key to the server function that loads it. In `input`, `{ "$param": "id" }` stands for the matched `id` param, `{ "$search": "page" }` for the first `page` query param of the URL (`""` when it has none; a raw `;` is part of the value, as in `URLSearchParams`), and any other JSON value is passed through as it is.
    A key `$layout[i].name` belongs to the layout `layouts[i]`, which gets it as its own data key `name`. Each layout level has its own keys, so `$layout[0].orgs`, `$layout[1].orgs` and the page's `orgs` are three keys. Every other key starting with `$` is reserved, and `i` is written without leading zeros. A table without layout data has no `$` keys.
    `optional: true` marks a key whose failure stays on its own read. The field is left out for every other key, and those are required: one that fails sets a cold load's status and puts the not-found page or an error view in the page's place. The keys of the `not-found` route's own page never count as required.

## hashed-assets.json

An example of `dist/client/.vite/gosolid-assets.json`, which the Vite plugin writes and the Go server reads to know which files it may cache forever. The server never serves it.

- `version` is `1`. A server ignores a list with any other version.
- `hashed` lists the files whose names hold a hash of their content, relative to `dist/client/`. The plugin takes this from the bundler and leaves out a file it isn't sure of. The server marks the ones under `assets/` immutable and revalidates every other file. Without a list it revalidates them all.

## trailing-slash.json

`routes` is a small route table. Each of `cases` gives a `path` and its canonical spelling under the `redirect` and `always` policies of `gosolid.WithTrailingSlash`. Under `preserve` every path is its own. Go answers a page request for any other spelling with a 308, and the router writes the canonical one into links and navigations, so the two have to agree.

## The /_data stream

`GET /_data?path=/machines/m1` answers with NDJSON: one JSON object per line, each with a `type`. Unknown fields are an error on both sides.

`path` may carry a query, escaped with the rest of it: `/_data?path=%2Fmachines%3Fpage%3D2` loads `/machines?page=2` and binds each `$search` input to it. The client sends only the query params the route's data reads, and none for a route that reads none.

`skip` lists layout levels whose data the client already has, as `skip=0,1`. Their loaders don't run and their keys get no data frames. A client sends it when it moves between routes under the same layout, so the layout's data loads once. A level the route doesn't have skips nothing.

| `type` | Fields | Meaning |
| --- | --- | --- |
| `match` | `buildId`, `route`, `params` | The first frame of a stream middleware let through. A client whose build ID differs from its own reloads the page instead of rendering. |
| `context` | `context` | What the route's middlewares returned, or, further on, what the not-found page gets. Optional; see below. |
| `data` | `key`, `ok`, then `data` or `error` | One per key in the route's `data`, layout keys included and skipped levels left out, in the order the loaders finish. Layout and page loaders run side by side. Keys don't repeat. When a required key fails with `not_found`, the `not-found` route's own page keys follow, each as `$not-found.name`. |
| `done` | none | Ends a stream that ran its loaders. |
| `redirect` | `location` | Middleware or a loader sent the client elsewhere. |
| `status` | `status` | Middleware stopped the request with that HTTP status. |

A stream takes one of four shapes:

1. `match`, an optional `context` frame, one `data` frame per key, then `done`.
2. A single `redirect` or `status` frame. Middleware runs before the server writes anything, so a denied request gets no `match` frame and learns nothing about the route: no ID, no params, no `context`, no `data` and no `done`.

3. `match`, an optional `context` frame, some of the `data` frames, then `redirect`. A loader answered with a same-origin redirect. A loader's redirect to another origin fails its key with `loader_failed` instead.

4. `match`, an optional `context` frame, some of the `data` frames, the not-found page's `context` frame, then `redirect` or `status`. A required key found nothing, and one of the not-found page's own middlewares stopped the request.

A stream that ends any other way was cut off.

The response is `application/x-ndjson; charset=utf-8` with `Cache-Control: no-store`, `X-Content-Type-Options: nosniff` and, when the server has a build ID, `X-Build-ID`. The server flushes after every frame. A server without a build ID sends `buildId: "dev"`.

Some requests get no stream. A missing, repeated or unsafe `path` (a query with a fragment, a control character or too many params counts as unsafe), or a `skip` that isn't a comma-separated list of levels, gets `400` with the JSON body `{"error":"bad_path"}`. A path no route matches gets `404` with `{"error":"no_route"}`, unless the table has a `not-found` route: then the stream is that route's, with status `404`.

Middleware sees the request with the page path and its query as its URL, so a login redirect built from the URL points back at the page, not at `/_data`. An off-origin redirect from middleware can't go in a `redirect` frame; the server logs it and sends `status` `500`.

### context

`context` is a JSON object mapping each middleware the route ran to the value it returned, the same map a cold load renders with as `props.context`. `{"auth":{"viewer":{"id":"u1","name":"Ada"}}}` becomes `props.context.auth.viewer`.

The server sends it right after `match`, which it sends only once the whole middleware chain has let the request through, and before any loader starts. It sends it only when the chain returned at least one value, so a route without middleware streams `match`, its `data` frames and `done`. A client treats a stream without a `context` frame as an empty context. The context belongs to the path the stream is for: two views on different paths each keep their own.

When a required key finds nothing and the `not-found` route has a middleware the matched route didn't run, or ran with another rule, the server runs it before it sends that key's frame. A `context` frame then comes right before the key's: the route's context with the not-found page's own values over it. A client tells it from the route's by what precedes it, another `context` frame or a `data` frame. If neither has gone out yet, the server sends the route's empty context first. A client that doesn't know the frame can ignore it. When one of those middlewares stops the request, the frame repeats the route's context and `redirect` or `status` ends the stream.

A middleware value that can't be encoded as JSON fails the request: the server logs the error and sends `status` `500` in place of the `context` frame.

### data

`ok: true` carries `data`, which may be any JSON value, `null` included.

`ok: false` carries `error` and no `data`. `error.code` is required and is one of the codes below. `error.message` is optional, and when present it is a fixed string written for the user, never the text of a Go error. The server logs the real error and keeps it there.

| `code` | When |
| --- | --- |
| `not_found` | The loader found nothing for its input. |
| `loader_failed` | The loader returned any other error. |
| `timeout` | The loader ran past the server's data deadline. |
| `forbidden` | The loader refused the viewer. |
| `bad_path` | The requested path was malformed or unsafe. |

`error-codes.json` lists the same codes. Go compares it with `gosolid.ErrorCodes()` and vitest with the `DataErrorCode` schema, so adding a code means changing all three.

### redirect

`location` is a path on the same origin. It starts with exactly one `/`, so `//evil.com` and `/\evil.com` are refused, and it has no control characters. The client navigates there, usually to a login page that returns with `next`.

### status

`status` is an integer from 400 to 599, such as `403` for a signed-in viewer without access. The client renders its error view for that status.

## Fixtures

- `data-stream.ndjson`: the loaders all succeed, on a stream without a `context` frame.
- `data-stream-context.ndjson`: the auth middleware lets the viewer through and its context arrives before the data.
- `data-stream-error.ndjson`: a loader fails with `not_found` and a safe message.
- `data-stream-not-found.ndjson`: the required `summary` finds nothing, and the not-found page's own `$not-found.popular` follows.
- `data-stream-not-found-context.ndjson`: the same, where the not-found page has a `flags` middleware of its own.
- `data-stream-loader-redirect.ndjson`: one loader answers, then another redirects.
- `data-stream-redirect.ndjson`: the auth middleware redirects a signed-out viewer to `/auth/login?next=/machines/m1`.
- `data-stream-status.ndjson`: the auth middleware stops the request with `403`.
- `data-stream-layout.ndjson`: the `orgs` route streams its layout's `$layout[2].orgs` key next to its own `members`, which reads the `page` search param.

Between them the fixtures use every frame type, and both test suites check that they still do.
