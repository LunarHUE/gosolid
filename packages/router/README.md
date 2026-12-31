# @lunarhue/gosolid

The Solid 2 side of GoSolid: route authoring helpers, the types that describe the contract with the Go server, and the client router.

GoSolid is pre-1.0, and a minor release can still break the API. The root entry has the route authoring helpers, contract types and `href()`. `@lunarhue/gosolid/data` has the `/_data` client (`createDataClient`, `DataLoadError`, `DataStreamError`, `withChunkSkewFallback`), `@lunarhue/gosolid/router` has `<RouterProvider>`, `<RouterView>`, `<Link>`, `useSearchParam`, the view state hooks, history, the scroll manager, `matchRoutes()` and `preloadRoutes()`, and `@lunarhue/gosolid/server` and `@lunarhue/gosolid/client` have the entries `@lunarhue/gosolid-vite` generates. A route's `search` schema can be any synchronous [Standard Schema v1](https://standardschema.dev) schema: Valibot, Zod or ArkType (see [Search params](#search-params)).

```sh
bun add @lunarhue/gosolid solid-js @solidjs/web
```

```tsx
// src/routes/(authed)/machines/[id]/page.tsx
import { call, defineRoute, param } from "@lunarhue/gosolid";

export const route = defineRoute({
  meta: { auth: { session: "required" } },
  data: {
    summary: call("machine.get", { id: param("id") }),
  },
  head: ({ data }) => ({ title: data.summary.data()?.hostname ?? "Machine" }),
});
```

A page or layout declares everything Go and the router read about it in one `route` export. `defineRoute` returns its argument unchanged and only checks types: `meta` holds Go middleware rules and `AppMeta`, `search` the query schema, `data` the server function calls and `head` the `<head>` tags. Each key is optional. `head` takes its `data` and `search` types from the keys beside it, so it needs no annotations.

`param("id")` stands for the matched route param. `query("page")` stands for the `page` query param of the URL, its first value or `""`, so `call("machine.list", { page: query("page") })` loads `/machines?page=2` with `{ page: "2" }`. Go gets that text as it is in the URL, not what `route.search` makes of it (see [Search params](#search-params)). Either fits any string field of the input, including optional fields and values nested in objects or arrays. A route whose data reads `query()` params loads again when one of them changes. Any other query param, such as a client-side filter, doesn't reach `/_data`, with one exception: a navigation that starts before the route's chunk is in sends the whole query, since the router doesn't know yet which params the data reads. Middleware shouldn't rely on seeing such a param there.

On a direct page load, middleware sees the page's whole query, and so does the middleware of a drawer or any other view beside the page. On a route with `meta`, if that query has parameters the view's loaders omit, the router keeps the server-rendered data and context with that query. For example, switching from `?tenant=a` to `?tenant=b` discards the server result for A. To have the next request include B, declare `query("tenant")` as a loader input.

So the first change to such a parameter after a page load asks `/_data` once, even for a client-side filter the server ignores. A drawer in `?p=` is part of the page's query too, so opening or closing one counts, and an open drawer loads again when another part of the page's query changes. After that one load, the parameter costs nothing until the next page load. A change to the hash alone doesn't ask. Routes without `meta` have no middleware and keep their data. So do routes whose `meta` has only keys Go declares with `app.AllowClientMeta`, when the not-found page has no middleware either.

If you pass your own `SharedDataCache` instead of `createSharedDataCache()`, honor `fullPath`. `seed` gets it as its last argument for data that is only right for one query, and `acquire` and `prefetch` get it for every load. Return a seeded entry only to a call with the same `fullPath`, and don't share its layouts' data. A cache that can't do that has to ignore a `seed` with `fullPath` and load the path instead. One that fills `path` with it can show one tenant's data to another.

A `layout.tsx` can have `data` too. The layout gets reads of its own keys as `props.data`, apart from the page's, and Go loads them side by side with the page's on a cold load and on `/_data`. Moving between routes under the same layout keeps its data: the router seeds the new route with the values it has and asks `/_data` to skip that layout. A cached route you come back to takes over newer layout values the same way. If one of the layout's loaders failed, the next route under it loads the layout again. A change to a param in the layout's own folder, such as `[org]` for `orgs/[org]/layout.tsx`, or to one of its `param()` or `query()` inputs loads it again, and so do `useRevalidator()` and a Go restart in dev. The folder's params count even when no input names them, so a loader can read what the middleware made of them. A layout above that folder is reused: if the loader of `orgs/layout.tsx` depends on `[org]` through the middleware, give it `param("org")` as an input, or it can reuse another org's data. A change to anything else the middleware reads, such as the session, needs `useRevalidator()`.

```tsx
// src/routes/(authed)/orgs/[org]/layout.tsx
import { call, defineRoute, param } from "@lunarhue/gosolid";
import type { LayoutProps } from "./$types";

export const route = defineRoute({
  data: { org: call("org.get", { id: param("org") }) },
});

export default function OrgLayout(props: LayoutProps) {
  return <nav>{props.data.org.data()?.name}{props.children}</nav>;
}
```

`call` only accepts server functions the Go app registered, with the input types Go declared. `gosolid gen` writes those into `.gosolid/server.d.ts` by augmenting `ServerCalls` and `ServerMiddleware`. Apps add their own route metadata by augmenting `AppMeta`:

```ts
declare module "@lunarhue/gosolid" {
  interface AppMeta {
    peek?: { surface: "peek" | "page" };
  }
}
```

### Types from Go

A nil Go slice or map encodes as JSON `null`, so its generated type includes `null`:

| Go field | TypeScript | Nil | Empty |
| --- | --- | --- | --- |
| `[]T` | `T[] \| null` | `null` | `[]` |
| `map[string]T` | `Record<string, T> \| null` | `null` | `{}` |
| `[]T` with `omitempty` | `?: T[] \| null` | left out | left out |
| `[]T` with `omitzero` | `?: T[] \| null` | left out | `[]` |

Default it where you read it, as in `<For each={props.data.list.data()?.items ?? []}>`. That covers a nil slice, a field left out and a read without a value.

A Go string type with constants generates `string`. To get a union, list the values in a `gosolid` tag:

```go
type Order struct {
	Status Status `json:"status" gosolid:"enum=open|closed"` // "open" | "closed"
}
```

The tag works on loader inputs, loader outputs and middleware rules. It changes only the type: Go doesn't check the values it receives or sends against the list, so validate an input in the loader. It goes on string fields. On a `[]Status` or `*Status` field, `gosolid gen` fails with `gosolid enum applies only to string fields`.

## The root layout and the document

The root `src/routes/layout.tsx` is the root layout. Its default export wraps every route, the not-found route included, and renders once, above the page and above any `<RouterView>` it holds. A navigation, in the page or in a secondary view, never unmounts it, so providers, CSS imports and drawers go there. The file is optional: without it the app gets a passthrough layout.

Without help, the server renders a default document around the app: `<html lang="en">`, a `<head>` with `<Head />`, and a `<body>` that holds `<div id="app">` and the entry's scripts. The browser hydrates `#app` only. To change the document, export `Document` from the root layout:

```tsx
// src/routes/layout.tsx
import { Head, type DocumentProps } from "@lunarhue/gosolid/router";
import type { LayoutProps } from "./$types";
import "../app.css";

export function Document(props: DocumentProps) {
  return (
    <html lang="de" class="dark">
      <head>
        <Head />
        <link rel="icon" href="/favicon.svg" />
      </head>
      <body>{props.children}</body>
    </html>
  );
}

export default function RootLayout(props: LayoutProps) {
  return <main>{props.children}</main>;
}
```

`Document` runs on the server only, outside hydration, and the Vite plugin drops it and the imports only it uses from the browser build. The stylesheets and assets it uses, directly or through a component, are still emitted and linked. `props.children` is the `#app` element and the scripts, so the markup around them can't drift from what the browser hydrates. `<Head />` writes the charset and viewport, the build ID, Solid's hydration script, the stylesheets and a `<link rel="modulepreload">` for every chunk the entry and the route need. Solid adds the same links for the `lazy()` components the page renders. `<Scripts />` is the module script that loads the entry; `Document` gets it inside `props.children`.

With `unsafeHydrateDocument: true` on the Vite plugin, the browser hydrates the whole `document` instead, and the root layout's default export renders `<html>` itself, with `<Head />` and `<Scripts />`. Reactive attributes on `<html>` and `<body>` then work, but anything that edits the document before hydration, such as a browser extension, can break it. `Document` is ignored in that mode.

### Content Security Policy

If your HTTP middleware already generates a nonce and sets the CSP header, pass that same value to GoSolid before serving the request.

```go
ctx := gosolid.ContextWithCSPNonce(r.Context(), nonce)
app.ServeHTTP(w, r.WithContext(ctx))
```

Alternatively, add `gosolid.WithCSPNonce()` to the options for `gosolid.New`. It generates a fresh nonce for each page unless HTTP middleware supplied one. Set the policy in GoSolid middleware that runs on the routes you want to cover, as in the basic example.

```go
if nonce := gosolid.CSPNonce(ctx); nonce != "" {
    gosolid.ResponseHeader(ctx).Set("Content-Security-Policy",
        "script-src 'nonce-"+nonce+"' 'strict-dynamic'; style-src 'self' 'nonce-"+nonce+"'")
}
```

The application owns the policy. Use a fresh, unpredictable [nonce for each response](https://www.w3.org/TR/CSP3/#security-nonces). Avoid serving cached HTML with a reused nonce. GoSolid passes it to Solid's streaming renderer, the hydration bootstrap, module preloads and entry scripts. `<Head />` also writes it into `<meta property="csp-nonce">`, where Vite reads it for the chunks a `<Link>` preloads in the browser, so a policy without `'strict-dynamic'` works too. For your own scripts in a custom `Document`, use `<script nonce={props.nonce} src="/analytics.js" />`. Without either option the document has no nonce.

The `<link rel="stylesheet">` tags `<Head />` writes have no nonce. If your policy sets `style-src`, or a `default-src` that covers styles, give it both sources: `style-src 'self' 'nonce-...'`. `'self'` allows the stylesheet links, and the nonce allows the `<style>` tags Vite adds in dev. With only one of them, dev and production differ:

| `style-src` | Dev | Production |
| --- | --- | --- |
| `'nonce-...'` | works once JavaScript runs, since Vite adds its own `<style>` | the browser blocks the page's stylesheets |
| `'self'` | the browser blocks Vite's `<style>` tags | works |
| `'self' 'nonce-...'` | works | works |

If your stylesheets come from another origin, such as a CDN, add that origin too.

## Entries

`@lunarhue/gosolid-vite` writes both entries for you. Write your own only to change what they do:

```tsx
// src/entry-server.tsx
import { createServerEntry } from "@lunarhue/gosolid/server";
import assets from "virtual:gosolid/assets";
import { routes } from "virtual:gosolid/routes";
import * as layout from "./routes/layout.tsx";

createServerEntry({ routes, assets, layout });
```

`createServerEntry` installs `__render` for Go's QuickJS runtime. Each render starts every loader of each requested view's route through Go at once, writes `<!DOCTYPE html>`, and streams the document with a `<RouterView>` inside `<RouterProvider>`, over a memory history at the request URL and with the middleware context Go passed. `layout` gives it the root layout's `Document`. `hydrateApp({ routes, head, hot, onRedirect, onStatus })` from `@lunarhue/gosolid/client` is the other half: it reads the build ID for the `/_data` skew check, follows the browser history with scroll restoration, loads the modules of the route in every view the server rendered and hydrates `#app`. Pass `unsafeHydrateDocument: true` to both for a whole-document app.

A `src/entry-client.tsx` of your own is the place for what the browser must do before it hydrates, such as setting up a scroll manager of its own.

## Views and links

`<RouterProvider>` holds the routes and a data cache. Each `<RouterView>` follows its own history and renders its route's layouts and page as an ordinary Solid subtree, so `useContext()` works inside it as anywhere else. A background page and a peek are two views over two histories, sharing one cache:

```tsx
import { createBrowserHistory, createSharedDataCache, Link, RouterProvider, RouterView } from "@lunarhue/gosolid/router";

const cache = createSharedDataCache();

<RouterProvider routes={routes} cache={cache} history={createBrowserHistory()} hot={import.meta.hot}>
  <RouterView name="page" />
  <RouterView name="peek" history={peekHistory} skipLayout />
</RouterProvider>;

<Link to="/machines/[id]" params={{ id: "m1" }}>m1</Link>;
```

A view without `history` follows the provider's. The generated entries give the provider a memory history at the request URL on the server and the browser's history on the client. A `<RouterView>` inside another view, such as a drawer in the root layout, never renders the root layout a second time, and leaves the head alone unless it gets `head`.

A view with no route for the path renders the `not-found` route, the one `not-found.tsx` makes, unless it has a `notFound` component of its own. Each layout and the page sit in the error boundary of their nearest `error.tsx`. An `error.tsx` catches what renders below its own folder's layout, so when a page or nested layout throws, the error view renders in its place and the layouts above it stay. The error view gets `error`, `params` and `reset`. `reset()` loads the route's failed data keys again and renders the boundary's content again.

`error` is `unknown`, since a component can throw anything. When a required loader failed it is a `DataLoadError`. Narrow it before you read `code`:

```tsx
// src/routes/error.tsx
import { DataLoadError } from "@lunarhue/gosolid/data";
import type { ErrorProps } from "./$types";

export default function ErrorView(props: ErrorProps) {
  const code = () => (props.error instanceof DataLoadError ? props.error.code : undefined);
  return (
    <div role="alert">
      <p>{code() === "forbidden" ? "You can't see this." : "Something went wrong."}</p>
      <button onClick={() => props.reset()}>Try again</button>
    </div>
  );
}
```

When a component threw, `error` is the value it threw, with one exception. On a cold load in production it is `Error("Internal Server Error")`, whatever the component threw, so the original message stays off the page. Don't pick what to show by a render error's class or message.

### When a loader fails

A key in `route.data` is required unless you say otherwise. When a required loader fails, the page isn't rendered without its data:

| The Go loader returns | Cold load | What shows |
| --- | --- | --- |
| `gosolid.ErrNotFound` or `gosolid.Status(404)` | 404 | `not-found.tsx`, inside the layouts above the failed key |
| `gosolid.Status(code)` | that code | the nearest `error.tsx` |
| `gosolid.Redirect(path)` | 302 | the page at `path` |
| `gosolid.ExternalRedirect(url)` | 302 | the other site, on a cold load only |
| any other error, a timeout or a panic | 500 | the nearest `error.tsx` |

A loader can redirect a cold load only before the server sends the shell. Read its key outside `<Loading>` or in `route.head` to make the shell wait, or redirect from middleware. Once the shell is out, a late redirect shows an error instead.

An SPA navigation shows the same views, except that it can't follow an `ExternalRedirect`: a loader that returns one fails with `loader_failed`, and middleware that returns one gives status 500. Link to those routes with a plain `<a>`. A request that never reached Go counts as a failure too. `props.error` is a `DataLoadError` whose `code` is safe to show, such as `loader_failed`. The Go error's text stays in the server log.

A layout's loader fails the layout. The view that takes its place sits where the layout was, so an `error.tsx` beside `layout.tsx` doesn't show it and the one a folder up does. When several keys fail, the outermost layout's failure wins. Within one level `not_found` wins. Without an `error.tsx` or `not-found.tsx` to show, the view renders a one-line message, and so does a failed root layout loader. If the error view throws as well, the next `error.tsx` up gets that error. With none left, Go answers in plain text with the status.

`not-found.tsx` can have `data` of its own, which loads only when the page shows. A failure there stays on the read.

It can have middleware of its own in `meta` too. When a required loader finds nothing, Go runs those middlewares, and the root layout's, before the page shows. One the route already ran with the same rule doesn't run again. The page's `context` then has their values beside the route's, and its loaders read them as well. If one of them redirects or answers with a status, that happens instead of the 404, as it does at a path no route matches.

Wrap a key in `optional()` when the page is still worth showing without it. Its failure stays on the read and never changes the status:

```tsx
export const route = defineRoute({
  data: {
    machine: call("machine.get", { id: param("id") }),
    metrics: optional(call("machine.metrics", { id: param("id") })),
  },
});

// In the page:
<Show when={props.data.metrics.error()}>
  <button onClick={() => props.data.metrics.retry()}>Try again</button>
</Show>
```

`retry()` loads the path's data again. The key that failed goes back to `pending`, and the keys that have a value keep it until their new one arrives. If the request itself fails, only the retried key and any others without a value get the error.

`optional()` returns the reference it got plus `optional: true`, so `data()` has the same type either way.

Only the page view decides the status. In a secondary view, such as a drawer, a failed loader shows that view's own not-found page or `error.tsx`, and the page around it stays. A redirect from any view's loader still answers 302.

A read inside `<Loading>` can fail after Go has sent the status and the shell. The response then finishes with the fallback in place, and the client shows the not-found page or `error.tsx` right after it hydrates, without asking `/_data` again. An `optional()` key's failure is in the streamed HTML instead, on its read. If the status matters, read the key outside `<Loading>`.

During a server render `status()` waits for its loader the way `data()` does, so the HTML never says `pending` beside a value, and so does `error()` of an `optional()` key. Outside `<Loading>` that wait holds the shell. Read a slow key inside `<Loading>`, its `error()` included.

### When middleware stops a request

Middleware is a Go function you make with `gosolid.NewMiddleware` and register with `app.Use("auth", auth)`. It runs for every route whose `meta`, or a layout's above it, has the key `auth`, before any loader or render.

On a cold load Go answers a stopped request itself, before it renders anything. A redirect is a 302. A status is a plain-text response, such as `Forbidden` with a 403, so neither your layouts nor the `status` component below show. To show a page of your own on a cold load, redirect to one. Go runs the middleware of every view `ResolveViews` returns, and a stop in any of them ends the whole request: a drawer in `?p=` whose middleware answers 403 makes the page a 403 too. That differs from a failed loader in a drawer, which leaves the page around it alone.

A client navigation asks `/_data?path=...` instead. The middleware's `r.URL` and `r.RequestURI` hold the URL of the page and not `/_data`, so a `next=` built from them points at the page. To tell the two apart, read the `Sec-Fetch-Dest` header. Browsers send `document` for a page load and `empty` for the `/_data` fetch. Other clients can leave it out or send anything, so don't base access on it.

When middleware turns a client navigation away with a status, such as 403, the view moves to the new URL and renders its `status` component in place of the page, inside the layouts the two routes share, and the title becomes the status code, such as `403`. `useViewStatus()` reads the status, and the next navigation clears it. The provider's `onStatus` still hears it. The shared layouts keep the data, context and params of the route before, `useParams()` included, so they don't mix two tenants. The `status` component's `useParams()` reads the new path's. A layout isn't shared when a param in its own folder changes: from `/orgs/a/x` to a stopped `/orgs/b/x`, `orgs/[org]/layout.tsx` leaves the screen and the status shows in the layout above it.

```tsx
<RouterView status={(props) => <p role="alert">The server answered {props.status}.</p>} />
```

The page view the entries render takes no props. A layout shows its own message instead, from `useViewStatus()`:

```tsx
export default function AuthedLayout(props: LayoutProps) {
  const status = useViewStatus();
  return (
    <Show when={status()} fallback={props.children}>
      {(code) => <p role="alert">{code() === 403 ? "You can't open this page." : `The server answered ${code()}.`}</p>}
    </Show>
  );
}
```

The cache keeps one `/_data` load per pathname. When the page moves to the path the peek shows, it renders from the peek's data without a request. An entry nobody shows stays fresh for `ttl` (10 seconds by default), which is what preloading fills. An entry with a failed key doesn't: the page keeps showing the failure while it is on screen, and coming back to it, or clicking a link whose preload failed, asks Go again. A page behind a `status` counts as not shown, though the layouts still on screen keep their data. With `hot={import.meta.hot}`, a Go server restart in dev reloads the data on screen.

### Views in a query param

`createQueryViewHistory(parent, param)` keeps a view's entries in one query param of another history, so a drawer can sit beside the page at `/machines?p=/machines/m1`. Give it to a named `<RouterView>` and keep that view mounted:

```tsx
import { createQueryViewHistory, Link, RouterView, useRouter } from "@lunarhue/gosolid/router";
import { createSignal, onCleanup } from "solid-js";

// src/routes/layout.tsx
export default function RootLayout(props: LayoutProps) {
  const drawer = createQueryViewHistory(useRouter().history!, "p");
  const [open, setOpen] = createSignal(!drawer.closed(), { ownedWrite: true });
  onCleanup(drawer.listen(() => setOpen(!drawer.closed())));
  onCleanup(() => drawer.dispose());

  return (
    <>
      <main>{props.children}</main>
      <aside hidden={!open()}>
        <button onClick={() => void drawer.close()}>Close</button>
        <RouterView name="drawer" history={drawer} skipLayout />
      </aside>
    </>
  );
}

// Anywhere in the page:
<Link to="/machines/[id]" params={{ id: "m1" }} view="drawer">m1</Link>;
```

`push` and `replace` set the param on the parent and leave its other params and its hash alone. Slashes stay readable, and a path's own query and hash are encoded into the value: `?p=/machines/m1%3Ftab%3Dlogs`. Every move is a move of the parent, so Back and Forward open, move and close the drawer. `close()` takes the param off and `path()` reads it.

The view is closed while the param is missing or holds anything but a same-origin path. The check is the one Go's `ValidatePath` makes: no `//` start, backslash, control character or `..` segment, encoded or not. A closed view renders nothing and loads nothing. It stays registered, so `<Link view="drawer">`, `navigate(route, { view: "drawer" })` and `useBeforeLeave(listener, { view: "drawer" })` reach it. A link to a closed view is never active.

Leave listeners on the drawer run when it moves or closes, and not when the page moves with the param kept. On a close, `event.location` is `event.previous`. The page's own view still hears every change of the param, as a navigation on the same route. A scroll manager on the parent scrolls to the top when the drawer opens unless its `shouldScroll` says no, such as `(update) => update.location.pathname !== update.previous.pathname`.

A `<Link view="drawer">` renders the drawer's path as its `href`, so a middle click opens the route as a full page. `drawer.href(path)` gives the URL that opens the drawer instead.

On the server, the generated entry's memory history carries the request's query, so the drawer renders at its path. For Go to load the drawer's data in the same request, add it as a view:

```go
app.ResolveViews(func(r *http.Request) []gosolid.ViewRequest {
	views := []gosolid.ViewRequest{{Name: gosolid.DefaultView, Path: r.URL.EscapedPath()}}
	u, err := url.Parse(r.URL.Query().Get("p"))
	if err != nil || u.Scheme != "" || u.Host != "" {
		return views
	}
	if path, err := gosolid.ValidatePath(u.EscapedPath()); err == nil {
		views = append(views, gosolid.ViewRequest{Name: "drawer", Path: path, Search: &u.RawQuery})
	}
	return views
})
```

Pass `&u.RawQuery` even when the drawer has no query. This keeps the drawer independent when it shares the page's pathname. If you omit `Search`, views on the request path inherit the request query and other views get an empty query.

Each view the server renders records its route's id in the page. `hydrateApp` loads those routes' modules before it hydrates, so the drawer keeps the server's elements, along with focus and anything typed before the JavaScript ran. It reads the recorded ids, not the URL, so this works for any history a view follows. When an import for a drawer fails, `hydrateApp` tries it once more. If that fails too, the page hydrates anyway, and the drawer's server HTML stays on screen without its handlers until the route loads, the drawer closes or the page's URL changes.

Go runs middleware for the views `ResolveViews` returns, and each gets its own route's `props.context` in the server's HTML. If you leave the drawer out, or register no `ResolveViews`, the page's context could be another tenant's, so the drawer renders its `fallback` on the server and while it hydrates, even if its route has no middleware. It mounts its layouts and page once `/_data` has sent the context, and until then its `context()` is `{}`. A redirect or status from the middleware ends the wait as on a navigation. If the drawer is still showing its initial fallback after your `onRedirect` handles sign-in, call `revalidate()` without a path to retry that initial load. If the load fails, an `error.tsx` outside the route's layouts, such as the root one, or a line of text shows, and `reset()` loads again. The same goes for a view your app mounts after hydration, and for the drawer's later paths, though a navigation keeps the route before on screen while it waits. A view on the path of one that Go rendered doesn't wait.

### Preloading

Every `<Link>` preloads its route's chunks and data once the pointer rests on it, or it holds focus, for 50 ms. Leaving or blurring before then cancels it, so sweeping across a navbar sends no requests. The chunks and the data load side by side, except for a link with a query whose chunks aren't in yet: they say which params the data reads, so its data loads after them. `preload` picks another mode per link, and `defaultPreload` and `defaultPreloadDelay` on `<RouterProvider>` change the defaults:

| `preload` | Loads | When |
| --- | --- | --- |
| `"intent"` (default) | chunks and `/_data` | after `preloadDelay` ms of hover or focus |
| `"viewport"` | chunks and `/_data` | once the link scrolls into view, through `IntersectionObserver` |
| `"chunks"` | chunks only | after `preloadDelay` ms of hover or focus |
| `false` | nothing | never |

`usePreload()` does the same from code, typed like `href()`. It fills the cache every view reads and hands the values to server function `hydrate` hooks:

```ts
const preload = usePreload();
void preload("/machines/[id]", { params: { id: m.id } });
void preload("/machines/[id]", { params: { id: m.id }, mode: "chunks" });
```

A preload the middleware answers with a redirect or a status does nothing you can see: no redirect, no `onStatus`, and no `onRedirect`, `onStatus` or `onVersionSkew` from the cache. The cache drops that answer, so a navigation after signing in asks the server again.

A `<Link>` whose view shows its route gets `aria-current="page"` and `data-active`, plus `activeClass` (else `inactiveClass`) on top of `class`. `/` matches only itself. Other links also match the paths under them on a segment boundary, so `/machines` is active on `/machines/m1` but not on `/machinesx`. `activeOptions={{ exact: true }}` turns that off, and `includeSearch: true` also needs the link's query params in the URL:

```tsx
<Link to="/machines" class="tab" activeClass="tab-on">Machines</Link>
```

`href()`, `<Link>` and `useNavigate()` take a route id from `RouteRegistry`, which the Vite plugin generates. A route with params won't compile without them:

```ts
import { href } from "@lunarhue/gosolid";

href("/machines/[id]", { params: { id: "m1" }, search: { tab: "logs" } }); // "/machines/m1?tab=logs"
```

The id keeps the brackets of the route's folders. An optional catch-all's is `"/docs/[[...slug]]"`, and `"/docs"` is a type error. `href("/docs/[[...slug]]")` gives `/docs`. See [File routes](../vite/README.md#file-routes).

These hrefs follow the app's trailing-slash policy, which Go sets with `gosolid.WithTrailingSlash`: under `always`, `href("/machines")` is `/machines/`. There is nothing to configure here. Call `href()` where you render, since a call at module scope can run before the policy is known. An app that writes `__render` by hand passes `req.trailingSlash` to `<RouterProvider trailingSlash>` on the server.

### Route contracts

A page can describe what it takes and gives back when an app opens it for a result, such as a picker or an edit form in a drawer. Export a type named `RouteContract`:

```tsx
// src/routes/projects/[projectId]/edit/page.tsx
export type RouteContract = {
  input?: { initialData?: ProjectSummary };
  result: ProjectReference;
};
```

`RouteContract<R>` from `@lunarhue/gosolid` reads it back for any route id, so the app types its own function without a second table of routes:

```ts
import type { HrefArgs, RouteContract, RouteId } from "@lunarhue/gosolid";

type ResultOf<R extends RouteId> = R extends unknown
  ? "result" extends keyof RouteContract<R> ? RouteContract<R>["result"] : undefined
  : never;

declare function openForResult<const R extends RouteId>(route: R, ...args: HrefArgs<R>): Promise<ResultOf<R>>;

const project = await openForResult("/projects/[projectId]/edit", { params: { projectId: "p1" } }); // ProjectReference
```

The fields are yours: GoSolid gives `input` and `result` no meaning and keeps every field as you wrote it. For a page without a contract `RouteContract<R>` is `undefined`. Test for a field with `keyof`, as above. `RouteContract<R> extends { input?: infer Input }` also matches a contract that has no `input`, and infers `unknown`.

A contract is a type and nothing else. It never reaches the bundles or `routes.json`, it adds no props to the page, and nothing passes the input or the result for you. The page's URL has to work without the input, since anyone can load it directly. A contract belongs to its page, so one exported from a layout is ignored. It can be a type alias, an interface or a type re-export, but it must be usable without type arguments, and a contract that is `any` counts as none.

`defineCallHooks` hooks a client cache into a server function. `hydrate` gets each value the server sent, and `subscribe` takes the key over on the client:

```ts
import { defineCallHooks } from "@lunarhue/gosolid";

defineCallHooks("graphql", {
  hydrate(input, payload) { graphcache.seed(input, payload); },
  subscribe(input) { return api.createQuery(input); },
});
```

`subscribe` never runs during server rendering, so it can use browser APIs such as `window`. The server's HTML has the loader's value. On a cold load the page hydrates with that value, then moves to the read `subscribe` returned as soon as its `status()` is no longer `pending`.

Each view calls `subscribe` once for a key and keeps the subscription while its input and its place in the app stay the same. A page's key gets a new subscription when the page's path changes. A layout's key gets one when a param in the layout's own folder changes, such as `[org]`, even if no input names it, and keeps it between the pages under that layout. `revalidate()` and a query param the input doesn't read leave it alone. When the call changes or the view stops showing the key, the router disposes the owner `subscribe` ran in, which runs its `onCleanup` callbacks. `hydrate` gets a value once, even when several views show it or a view comes back to it. A reload sends a new value.

### Read adapters

A key in `route.data` reads as a `DataRead` of its server function's output. When one server function runs many documents, that output is `unknown`. Pass `call()` a third argument, a read adapter, to choose what the page gets instead:

```ts
import { call, type BoundInput } from "@lunarhue/gosolid";
import { createEffect, createMemo, createSignal } from "solid-js";

interface TypedDocument<Result, Vars> {
  readonly text: string;
  readonly types?: (variables: Vars) => Result; // only carries the types
}

export const gql = <Result, Vars extends Record<string, string>>(document: TypedDocument<Result, Vars>, variables: BoundInput<Vars>) =>
  call("graphql", { query: document.text, variables }, (read, input) => {
    const [pushed, setPushed] = createSignal<{ value: Result }>();
    const ready = createMemo<boolean>((before) => before === true || read.status() === "success");
    // Effects run only in the browser. The cleanup it returns closes the socket.
    createEffect(ready, (ok) => (ok ? socket.subscribe(input, (value: Result) => setPushed({ value })) : undefined));
    return {
      value: () => pushed()?.value ?? (read.data() as Result | undefined),
      confirmed: () => pushed() !== undefined,
      error: read.error,
      retry: read.retry,
    };
  });
```

```ts
export const route = defineRoute({
  data: {
    machine: gql(MachineDocument, { id: param("id") }),
    fleet: gql(FleetDocument, { org: query("org") }),
  },
  head: ({ data }) => ({ title: data.machine.value()?.machine.name ?? "Machine" }),
});
```

`props.data.machine.value()` has `MachineDocument`'s result type, in the page and in `head`, and a layout's keys work the same way. `BoundInput<Vars>` checks variable names and types, and lets `param()` and `query()` fill the string ones. `routes.json` records the server function, input and optional flag. The adapter stays in the route module.

The router runs the adapter on the server and in the browser, and hands it the value Go sent as `read`:

- **Seeds.** On hydration `read.data()` already has the server's value, without a request. After a navigation it has the `/_data` one.
- **Lifetime.** In the browser the adapter runs once per view and call. The view keeps it while the key, server function and resolved input stay the same, so a revalidation, an unrelated query param or a new page under the same layout doesn't restart a subscription. When the call changes or the view closes, the router disposes its owner, which runs its cleanups. The server may run it again when a suspended render starts over.
- **Several views.** Each view runs its own adapter. Share one stream between them in your client, by counting its subscribers.
- **Preloads** never run adapters.
- **Suspension.** On the server `read.data()` and `read.status()` suspend until the loader answers, and `read.error()` does for an `optional()` key. Call them inside the accessors you return, not in the adapter's body.
- **Errors.** Wrap an adapted call in `optional()` to handle a loader failure through `read.error()` on the server and in the browser. Required failures render the route’s recovery UI. What the adapter throws reaches only the components that read the key. An `error.tsx` reset loads a failed key again, whatever interface you return.

During a retry or a revalidation `read.data()` keeps its old value until the new one arrives. It is `undefined` while a navigation to another path loads, and while a key that failed loads again. Freshness, retries of a live stream and deduplication belong to your client. Take reads from `props.data` when you use them, since a param change makes new ones. A key with an adapter ignores its server function's `subscribe` hook; `hydrate` still runs.

## Search params

A page's `route.search` is a schema for its query string. Any [Standard Schema v1](https://standardschema.dev) library works, such as Valibot, Zod or ArkType, as long as it validates synchronously; the router calls `~standard.validate` and depends on none of them. The page reads it with `props.search()`, which updates in place when the query changes. A param the schema rejects falls back to its default, and the others keep their values:

```tsx
export const route = defineRoute({
  search: v.object({
    tab: v.optional(v.picklist(["overview", "metrics", "logs"]), "overview"),
  }),
});

export default function MachinePage(props: PageProps) {
  return <Tabs value={props.search().tab} />;
}
```

`href()`, `<Link>` and `useNavigate()` check `search` against the target route's schema. A route without `route.search` takes no `search` keys there, even if its `data` reads `query("q")`, and passing one is a type error that names `RouteHasNoSearchSchema`. Declare every param you link with in `route.search`.

TypeScript reads the param types from the schema's `~standard.types`. The libraries above set it. A schema you write by hand needs it too: without it the schema still validates, but `props.search()` and `useSearchParam()` give `unknown`.

`query()` in `route.data` skips `route.search`. Go gets the first value in the URL, or `""` without one, and never a default. With `status: v.optional(v.picklist(["all", "open"]), "all")` in the schema and `query("status")` in the data:

| URL | `props.search().status` | Go's input |
| --- | --- | --- |
| `?status=open` | `"open"` | `"open"` |
| `?status=bogus` | `"all"` | `"bogus"` |
| no `status` | `"all"` | `""` |

So check the value in the Go loader as well, and apply the same default there.

To change the query of the page on screen, such as for pagination or a sort order, pass `.` as the route. The view keeps its pathname and params. `search` replaces the query, or as a function gets the current one and returns the next. Keys it sets to `undefined`, `null` or `""` drop out of the URL:

```tsx
import { Link, useNavigate } from "@lunarhue/gosolid/router";

<Link to="." search={(prev) => ({ ...prev, page: Number(prev.page ?? 1) + 1 })}>Next</Link>;

const navigate = useNavigate();
void navigate(".", { search: (prev) => ({ ...prev, sort: "desc", cursor: undefined }), replace: true });
void navigate(".", { search: (prev) => ({ ...prev, q }), view: "peek" });
```

`prev` holds the params the page's schema reads, parsed, and every other param of the URL as a string, so `{ ...prev }` keeps `utm_source` and the like. Parsed means with the schema's defaults filled in, so an updater that spreads `prev` writes those into the URL. If `status` defaults to `"all"`, `search={(prev) => ({ ...prev, q: "x" })}` links to `?status=all&q=x`. Set `status: undefined` in the result to leave it out. A plain object, `search={{ q: "x" }}`, writes only its own keys. With `.`, `prev` is typed as `{ readonly [key: string]: unknown }`. A route id takes an updater too, and there `prev` and the result are typed with that route's search. Without `search`, `.` keeps the query, and the hash is only what `hash` says. A `<Link>` builds its href from the location its view shows, on the server and in the browser, and follows it. With Go's `WithRewrite` the server renders the rewritten URL. The link switches to the browser URL during hydration. `navigate()` starts from the view's history entry, so two calls in a row both count. While an async `beforeLeave` listener decides on the first, a second `navigate(".")` waits, then starts from the result. A second call with a route id doesn't wait: it overtakes the first, which resolves to false, even if its `search` is an updater.

The router writes a `Date` in `search` as its ISO string, such as `2026-01-15T00:00:00.000Z`, so the schema has to accept one: `v.pipe(v.string(), v.toDate())` does, `v.isoDate()` alone doesn't. A param that a page's own updater passes along unchanged keeps the text it had in the URL. An invalid `Date` is left out.

`?tag=red` can mean one string or a list of one. The schema gets the string first and, if it rejects that, `["red"]`, so `v.optional(v.array(v.string()), [])` reads one value or several. This retry also applies when a cross-field check reports an error on that key. If your schema accepts both forms, check both in the rule. A schema that swallows the error itself, with Valibot's `v.fallback` or Zod's `.catch`, never sees the array. Give the array a default instead.

A param that repeats, as in `?q=a&q=b`, reaches the schema as `["a", "b"]`. A schema for one string rejects that, so `v.optional(v.string())` reads `undefined`, while `query("q")` sends Go `"a"`.

A filter that only one component cares about doesn't have to live in the route file. `useSearchParam` reads and writes one param of the view the component is in:

```tsx
import { useSearchParam } from "@lunarhue/gosolid/router";

const [status, setStatus] = useSearchParam("status", v.optional(v.picklist(["all", "open"]), "all"));
setStatus("open"); // replaces ?status=..., keeping the rest of the URL
setStatus(undefined, { push: true }); // removes it, as a new history entry
```

Writes go through the view's history, so a `beforeLeave` listener can block them, and every component reading the param updates.

## View state and revalidation

Components inside a view read its state without props. Outside every view they read the `page` view.

```tsx
import { useLocation, useNavigation, useParams, useRevalidator } from "@lunarhue/gosolid/router";

const location = useLocation(); // location().pathname, location().search
const params = useParams<{ id: string }>(); // params().id
const navigation = useNavigation(); // navigation.state() is "loading" while chunks, data or middleware are in flight
const { revalidate, state } = useRevalidator();

async function rename(name: string) {
  await fetch(`/api/machines/${params().id}`, { method: "POST", body: name });
  await revalidate();
}
```

The browser never sends the `#hash` or an entry's history state to the server. On a cold load or a reload, `location().hash` is `""` and `location().state` is `undefined` while the page hydrates, as in the server's HTML, and both take the browser's values right after. A one-time read during component setup or in `onSettled` can still see the empty values. `onSettled` does not run again when the browser values arrive. To react to the change, read `location()` in JSX, a memo, or the first (tracked) function of `createEffect`. An effect that tracks the location can run twice on a load with a hash or saved state.

The new page shows as soon as its first loader answers, and `navigation.state()` stays `"loading"` until the last one has.

`revalidate()` loads the data of every view again and drops cached copies; `useRouter().revalidate(path)` does it for the views on one path. The path may hold spaces and non-ASCII characters raw or percent-encoded. A param that can hold `/`, `?`, `#` or `%` has to be encoded, so build its path with `href()`. Each value stays on screen until its new one arrives, and it doesn't count as a navigation. The promise resolves when every loader has answered, or the view has moved. If the server is on a new build, the router reloads the page instead. When a `beforeunload` prompt comes up and the user cancels that reload, the promise rejects with a `DataLoadError`, since no new data arrived. Catch it if your page guards against leaving. When a second call overtakes the first, both promises resolve with the second call's data. During a navigation, `revalidate()` loads the new page's data again, and a view that shows a middleware status asks the middleware again, so the page comes back once access is granted. If the session expired and the middleware answers with a redirect frame, the view follows it, to the login page say, and the promise resolves.

### Expired sessions

Every load a view holds ends the same way, whether a navigation, `revalidate()`, a read's `retry()`, an `error.tsx` `reset()` or a Go restart in dev started it. A redirect frame moves the view to its `location`, and a status frame shows the view's `status` component in place of the page and calls `onStatus`. If no Solid route matches the `location`, as with a `/signin` that a plain Go handler serves, the browser loads it as a full page. Pass `onRedirect` to take over the redirect, to show a sign-in dialog or save a draft before leaving; the view then stays where it is. `hydrateApp` takes both hooks and hands them to the provider. To pass them, write your own `src/entry-client.tsx` in place of the generated one:

```ts
// src/entry-client.tsx
import { hydrateApp } from "@lunarhue/gosolid/client";
import { routes } from "virtual:gosolid/routes";

await hydrateApp({
  routes,
  hot: import.meta.hot,
  onRedirect(location, path) {
    saveDraft();
    window.location.assign(location);
  },
  onStatus(status, path) {
    if (status === 401) showSignIn(path);
  },
});
```

### Page meta in layouts

A layout can read the `route.meta` of the page it wraps. `useRouteMeta()` merges the meta of the route's layouts, outermost first, and puts the page's on top, key by key, the same merge routes.json gets for Go. So a layout can draw one frame for many pages, each declaring its own title:

```tsx
// src/routes/(auth)/login/page.tsx
export const route = defineRoute({ meta: { frame: { title: "Sign in", width: "sm" } } });

// src/routes/(auth)/layout.tsx
import { useRouteMeta } from "@lunarhue/gosolid/router";

export default function AuthLayout(props: LayoutProps) {
  const meta = useRouteMeta();
  return (
    <section class={`card ${meta().frame?.width ?? "md"}`}>
      <h1>{meta().frame?.title}</h1>
      {props.children}
    </section>
  );
}
```

Declare `frame` on `AppMeta` and `meta().frame` is typed. Go fails a request whose meta has a key no middleware owns, so call `app.AllowClientMeta("frame")` in Go too. The page's `frame` replaces the layout's whole, since the merge goes one key deep.

`useRouteMatches()` lists the layouts and page one by one, outermost first, as `{ id, kind, meta }`. A page's id is its route id; a layout's is its file, such as `src/routes/(auth)/layout.tsx`. `useView()?.matches()` and `useView()?.meta()` read the same for one view.

Both are reactive. They change when a navigation commits, so the old page's meta stays until the new route's chunks load. The server renders with the route's modules loaded and the browser hydrates with the same ones, so the frame never flashes empty. While a status shows in place of the page, the list ends at the shared layouts and the meta is theirs. A `page.client.tsx` page's meta stays out, as it does in routes.json.

### Route meta types

`RouteMeta<R>` is the type of the same merged meta for any route id, known at compile time. `defineRoute` keeps literal values, so an app can work out which routes support something from the meta they already declare. Say a settings layout opens its pages in a drawer, one page wants a dialog, and another opts out:

```tsx
// src/route-meta.ts
declare module "@lunarhue/gosolid" {
  interface AppMeta {
    presentation?: "drawer" | "dialog" | false;
  }
}
export {};

// src/routes/settings/layout.tsx
export const route = defineRoute({ meta: { presentation: "drawer" } });

// src/routes/settings/profile/page.tsx
export const route = defineRoute({ meta: { presentation: "dialog" } });

// src/routes/settings/billing/page.tsx
export const route = defineRoute({ meta: { presentation: false } });
```

```ts
import type { HrefArgs, RouteId, RouteMeta } from "@lunarhue/gosolid";

type Presentable = {
  [R in RouteId]: RouteMeta<R> extends { readonly presentation: "drawer" | "dialog" } ? R : never;
}[RouteId];
type PresentationOf<R extends RouteId> = RouteMeta<R> extends { readonly presentation: infer P } ? P : never;

declare function open<const R extends Presentable>(route: R, as: PresentationOf<R>, ...args: HrefArgs<R>): void;

open("/settings/profile", "dialog");
open("/settings/profile", "drawer"); // error: the page replaced the layout's "drawer"
open("/settings/billing", "drawer"); // error: billing opted out
```

The merge follows `useRouteMeta()`:

- An inner layout, then the page, replaces a whole key. Nothing inside a key is merged.
- A key left out inherits the outer value. To opt out, set a value your app reads that way, such as `false`.
- A key that no layout or page sets isn't in the type, so `RouteMeta<R>["presentation"]` is an error on such a route.
- A `page.client.tsx` page's own meta doesn't count. Put it on a layout.

`RouteMeta<R>` doesn't say which file set a key. `InferMeta<[typeof Page]>`, with `import type * as Page from "./page"`, is what one page declares without its layouts. `InferMeta` takes any list of route modules, outermost first.

These types don't make metadata available at runtime before a route loads. In `route.head`, a helper that reads the current route's metadata can make TypeScript infer the type of `route` from itself (TS7022). This includes helpers constrained by `Presentable` above, even if you call them for a different route, because `Presentable` reads every route. Break the cycle by importing `HeadDescriptor` from `@lunarhue/gosolid` and annotating the return type, as in `head: (): HeadDescriptor => ({ title: presentUrl("/settings/profile") })`. You can also call the helper in the component instead.

## Head

`route.head` sets a route's title, `<meta>` and `<link>` tags. It is the tags themselves, or a function of `{ params, search, data, context }` that returns them. A page's head reads the page's data and a layout's head the layout's own. A layout's `titleTemplate` wraps the titles of the pages inside it:

```tsx
// layout.tsx
export const route = defineRoute({
  head: { titleTemplate: "%s | Acme", links: [{ rel: "icon", href: "/favicon.svg" }] },
});

// machines/[id]/page.tsx
export const route = defineRoute({
  data: { detail: call("machine.get", { id: param("id") }) },
  head: ({ data, params }) => ({
    title: data.detail.data()?.hostname ?? "Machine", // "m1.lab | Acme"
    meta: [{ name: "description", content: "One machine" }],
    links: [{ rel: "canonical", href: `https://acme.test/machines/${params.id}` }],
  }),
});
```

`HeadMeta` is one of the real `<meta>` shapes: `{ name, content }`, `{ property, content }`, `{ "http-equiv", content }` or `{ charset }`. Common names such as `description`, `og:title` and `twitter:card` autocomplete, and any other string still passes. A `{ name: "description" }` without `content` fails to compile. `HeadLink` autocompletes `rel` values and takes a fixed set of attributes (`as`, `type`, `sizes`, `media`, `crossorigin`, `hreflang`, `integrity` and a few more), so a misspelled one is a compile error.

Meta tags and links add up from the outermost layout in. A deeper tag replaces every outer one with the same `name`, `property` or `http-equiv`, and a deeper canonical link replaces the outer one. Any other deeper link replaces an outer one with the same `rel`, `href` and `hreflang`. Within one `head`, the last meta tag with the same `name` or `http-equiv` wins, so `[...defaults, { name: "description", content }]` replaces a default. Two exceptions repeat: a `name` can have one tag for each `media`, as `theme-color` does, and repeatable properties such as `og:image` stay in order. For `og:title`, `og:type`, `og:url`, `og:description`, `og:site_name`, `og:determiner` and `og:locale`, the last value wins.

A deeper `property` tag replaces only the same `property`. A page that sets `og:image` drops all of its layout's `og:image` tags but still gets the layout's `og:image:width` and `og:image:alt`, so set those on the page too.

### Title templates

`titleTemplate` is a string with `%s` for the title, or a function of it. The nearest template above a route wraps the route's title, and a nested layout's template replaces the outer one for the routes inside it. A template never wraps the title on its own level, so a layout can set `{ title: "Acme", titleTemplate: "%s | Acme" }` and get "Acme". A function template gets `undefined` when no route inside it sets a title, which gives those pages a default title. `titleTemplate: null` opts a route, and the routes inside it, out of the templates above:

```tsx
// layout.tsx: "Machines · Acme" for a page titled "Machines", "Acme" for one without a title
head: { titleTemplate: (title) => (title === undefined ? "Acme" : `${title} · Acme`) },

// docs/layout.tsx: "Intro · Docs · Acme" for a page titled "Intro", "Docs · Acme" for one without a title
head: { title: "Docs", titleTemplate: "%s · Docs · Acme" },

// login/page.tsx: "Sign in to Acme", as written
head: { title: "Sign in to Acme", titleTemplate: null },
```

The server and the client merge heads the same way, so the `<title>` a page loads with matches the `document.title` a navigation to it sets.

A template for the whole app goes in the root `src/routes/layout.tsx`, which wraps every route, the not-found route included. Its `Document` takes no `head`: it only runs on the server, so a client-side navigation would never see it. An app with hand-written entries can pass the head to `createServerEntry({ head })` and `hydrateApp({ head })`, or to `<RouterProvider head>`. The routes' heads merge into it as a nested layout's would. Pass the same head on both sides, or the title changes when the page hydrates.

The server renders them into `<head>` with Solid's `useHead`, so the server entry has to render the whole document.

The tags go out with the first HTML, so the server waits for every loader that `head` reads, even one the page only reads inside `<Loading>`. The browser gets nothing until those loaders answer, and that `<Loading>` shows its content instead of its fallback on a cold load. A failure of a required one sets the HTTP status, and so does any other required loader of the page that fails during the wait, even one `head` doesn't read. Loaders `head` doesn't read stream as before. To get the first HTML out sooner, leave slow data out of `head`, or put the fields it needs in a faster loader of their own. A `head` that throws after waiting for data, such as one reading a field of an `optional()` value that failed, leaves the page without any of its tags. The server logs the error and the status stays as it was. One that throws without waiting fails the render with a 500.

On the client the router sets `document.title` and replaces the `<meta>` and `<link>` tags it marked with `data-gosolid-head`. A link both routes have keeps its node, so a stylesheet isn't fetched again. Tags the app wrote itself stay. Only the page view sets the head. A view with `skipLayout`, such as a peek, leaves it alone unless it gets `head`.

## Hydration

`createServerEntry` and `hydrateApp` (see [Entries](#entries)) do all of this for you, and the entries `@lunarhue/gosolid-vite` generates call them. A cold load streams each view's data into the page, and the client adopts it without a `/_data` request.

### Hand-written render and hydrate (advanced)

Read on only if you write `__render` yourself instead of calling `createServerEntry`. On the server, `<RouterProvider>` sends the `context` and `serverContexts` it was given, and each `<RouterView>` sends its path's data through Solid's hydration channel (`getHydrationWriter`). The client's router adopts them before its first load, so a cold load makes no `/_data` request. After that, each view gives its layouts and page the middleware context from the `context` frame of the `/_data` stream it loaded, so a navigation from a public page into a signed-in group, or from `/org/acme` to `/org/globex`, re-renders with the new context. A path the view has only seen server-rendered keeps the context the server sent. `context` is the page's. If Go renders views beside it, also pass `serverContexts`, a `Map` from every view's pathname, the page's included, to its entry in `req.contexts`. Without it they all get the page's. With it, a view beside the page that isn't in the map renders its `fallback` until `/_data` sends its context. On the client, a `context` prop replaces the page's context the server sent, but not those of the other views in `serverContexts`. A context from `/_data` replaces them all. Seed the cache before rendering and pass the page's middleware context:

```tsx
// ssr.tsx, run by the Go server's QuickJS runtime
globalThis.__render = async (req) => {
  const cache = createSharedDataCache();
  cache.seed(path, await loadData(path)); // from __goFetch(view, key)
  const html = renderToString(() => <Document cache={cache} context={req.contexts?.[0]} />);
  __hostWrite(html);
  __hostDone();
};

// client.tsx
hydrate(() => <App cache={createSharedDataCache()} />, document);
```

To stream, hand the cache the loaders' promises with `cache.stream(path, { key: promise })` and render with `renderToStream`. On the server, a page's `data()` read is then a Solid async read: one outside `<Loading>` holds the shell until its key lands, and one inside a `<Loading>` boundary flushes the fallback with the shell and streams its fragment when the key arrives. The view sends the path's data as a promise that settles with the last key. If a required key fails, that read renders as still loading, and the client shows the failure once it has hydrated, without asking `/_data`. An `optional()` key's read renders its failure. To render a failure you already know of, pass its code to `cache.seed(path, values, { key: "not_found" })`.

```tsx
const cache = createSharedDataCache();
// __goFetch(view, key) loads the data req.views[view]'s route declares under key.
// Go picks the server function and binds its input from routes.json.
cache.stream(path, { machine: __goFetch(0, "machine"), metrics: __goFetch(0, "metrics") });
renderToStream(() => <Document cache={cache} context={req.contexts?.[0]} />).pipe({ write: __hostWrite, end: () => __hostDone() });
```

## Client-only components

`clientOnly(loader)` wraps a component that needs the browser, such as an editor, a chart or a map:

```tsx
import { clientOnly } from "@lunarhue/gosolid";

const Chart = clientOnly(() => import("./Chart.client"));

<Chart series={points()} fallback={<div class="chart-skeleton" />} />;
<button onPointerEnter={() => void Chart.preload()}>Show chart</button>;
```

It takes the loaded component's props plus `fallback`. The server renders `fallback`, and so does the client while it hydrates, so the markup matches; the browser then loads the module and swaps the component in. Created after hydration, as on an SPA navigation, it starts loading at once, and a module the same `clientOnly()` component already loaded renders without the fallback. Each `clientOnly()` call keeps its own, so export the component from one module to share it between routes. `preload()` starts the import early. A failed import throws to the nearest `error.tsx` or `<Errored>`, and the next one tries again. With `@lunarhue/gosolid-vite`, the server bundle never contains the loader or what it imports, and `import Chart from "./Chart.client"` makes the same component from a `.client.tsx` file without the wrapper, shared by every module that imports it. See [Client components](../vite/README.md#client-components).

## History

The router keeps its own history over the browser's. Each entry gets a `__idx` in `history.state`, so the router knows how far Back or Forward went and can save scroll positions per entry. If other code replaces that state, as a scroll spy calling `history.replaceState(null, "", "#part")` does, the router finds the entry's position with the browser's Navigation API. In a browser without it, the router goes by the URL, which can't tell every case apart, so pass `history.state` along instead of `null`.

A history of your own may leave out `canGoBack` and `update`. Without `canGoBack`, `navigate.back()` always takes its fallback. Without `update`, search param writes call its `push` or `replace` at once. If you wrap a history as `{ ...history, replace }`, the copied `update` calls the original's `replace` and not yours. Wrap `update` too, or leave it out:

```ts
const { update: _, ...rest } = history;
const logged = {
  ...rest,
  replace(to: string, state?: unknown) {
    console.log("replace", to);
    return history.replace(to, state);
  },
};
```

```ts
import { createBrowserHistory, createScrollManager } from "@lunarhue/gosolid/router";

const history = createBrowserHistory();

createScrollManager({
  onNavigate: () => document.querySelector("h1")?.focus(),
}).attach(history);
```

The scroll manager puts the page back where it was on Back and Forward and starts a push at the top or the `#hash` target. While the views on its history load, it keeps aiming until the page is long enough or the target exists, for up to a second after they finish. It stops as soon as the user scrolls, in the window or in an element. On the history from `createBrowserHistory`, the first manager that isn't `disabled` also saves positions in `sessionStorage`, so they survive a reload and Back to an entry of an earlier page load. A peek view passes `disabled: true`, or a `shouldScroll` hook, so opening it doesn't move the page behind it. `createMemoryHistory` does the same without a window, for server rendering and tests.

### Going back in a view

A drawer or a nested settings page often has a Back button of its own. After a direct load of `/settings/tokens/new` there may be nothing to go back to, or only another site. `navigate.back()` goes back in the history when the view knows the entry before, and otherwise replaces the entry with a destination the route names:

```tsx
// src/routes/teams/[team]/tokens/new/page.tsx
export const route = defineRoute({
  back: ({ params }) => ({ to: "/teams/[team]/tokens", params: { team: params.team } }),
});

function BackButton() {
  const navigate = useNavigate();
  return <button onClick={() => void navigate.back()}>{navigate.canGoBack() ? "Back" : "All tokens"}</button>;
}
```

`navigate.canGoBack()` is reactive. It reads the nearest view, else `page`:

- On the browser's history it is true once the page has seen an earlier entry since it loaded. After a direct load or a reload it is false until the next push.
- In a query view it is true when the entry before shows another path in the same view, and the view has been open since. It is false on the entry that opened the view, and where Back would move only the page behind it.
- On a memory history it is true while an entry comes before.
- On a history of your own without a `canGoBack` method it is false.

When it is true, `navigate.back()` calls `history.go(-1)`. If a `beforeLeave` listener blocks that, the view stays where it is and no fallback runs. When it is false, the view goes to the first of these, with a `replace` that the listeners can block too:

1. The argument, as in `navigate.back("/settings")`.
2. The page's `route.back`.
3. The `route.back` of its nearest layout that has one.

Without any of them, or in a closed view, nothing happens and it resolves to false. It also resolves to false when a listener blocks the replace. For a real Back it resolves to true at once, before the listeners decide. In a query view, the replace keeps the page's path, its other params, its hash and the entry's history state. The browser's own Back button works as before.

A destination is the id of a route that needs no params, or `{ to, params, search, hash }`, checked like `href()`. `to: "."` keeps the view's path, so `{ to: ".", search: {} }` clears its query. `route.back` may also be a function of `{ params, search }`. If it returns `undefined`, the next layout decides. `params` has every param name in the app, since a route file's types don't know its own path, so read only those in the file's path. `search` is the query as the page's schema parses it, and in a layout it has no typed keys.

TypeScript reports a circular type, TS7022, when two routes' `back` each give the other's `search`, or a route's gives its own by id. Use `"."` for a route's own search, or pass one of the two to `navigate.back()` instead.

### Leaving a page

`useBeforeLeave(listener, options)` runs `listener` before the nearest view leaves its entry, for as long as the calling component is mounted. The navigation goes ahead unless the listener calls `event.preventDefault()`:

```tsx
import { useBeforeLeave } from "@lunarhue/gosolid/router";

function SettingsForm() {
  const [dirty, setDirty] = createSignal(false);

  useBeforeLeave(
    (event) => {
      if (dirty() && !confirm("Discard your changes?")) event.preventDefault();
    },
    { when: dirty },
  );
  // ...
}
```

The listener may be async, for a dialog of your own: `async (event) => { if (dirty() && !(await ask())) event.preventDefault(); }`. The `event` is the navigation, with `action`, `location`, `previous` and `delta`. A listener returns nothing, so a boolean, which could mean either allow or block, is a type error.

A blocked navigation makes `push` and `replace` resolve to false, and a blocked Back or Forward is undone with `history.go(previous - next)`. Listeners run in the order they were added, and the first one that blocks stops the rest. One that throws or rejects blocks too, and `push` or `replace` rejects with its error. A listener removed while an earlier one is still waiting, because its component unmounted, doesn't run.

A newer navigation overtakes one whose listener is still deciding, and the answer to the older prompt no longer counts. If the older one was Back or Forward, the router returns the browser to the current entry first. Search param writes with `useSearchParam` or `navigate(".")` wait for each other instead, and the listener runs for each. Don't await such a write inside a listener that is deciding on another one: each would wait for the other, and neither would settle. A listener whose promise never settles holds up later search param writes the same way, until a link, another `push` or `replace`, or Back overtakes them. So settle the promise when your dialog closes or unmounts.

While any listener is registered, the browser also asks before the tab closes. `when` narrows that to the times it returns true, such as while a form has unsaved changes. In-app navigations run the listener either way. Pass `view: "peek"` to guard a view other than the nearest one. The layout may render that view after the component. If no such view has mounted once the render settles, it throws GS510.

Outside a component, call the history's own `beforeLeave`, which returns a function that removes the listener:

```ts
const stop = history.beforeLeave((event) => {
  if (upload.running()) event.preventDefault();
});
```

`history.guardLeave(guard)`, where the guard returns false to block, still works and is deprecated. It goes away before 1.0. To move off it, turn `guardLeave(() => !dirty() || confirm(message))` into `beforeLeave((event) => { if (dirty() && !confirm(message)) event.preventDefault(); })`.

The package ships ESM only.
