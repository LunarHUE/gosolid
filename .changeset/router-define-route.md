---
"@lunarhue/solidgo": minor
---

Routes declare everything in one export: `export const route = defineRoute({ meta, search, data, head })`. Every key is optional, and `defineRoute` returns its argument unchanged. `meta` keeps literal rules such as `"required"`, so `InferContext` still narrows the viewer. `head` is either the tags themselves or a function of `{ params, search, data, context }`, and it takes the types of `data` and `search` from the keys beside it, so `head: ({ data }) => ({ title: data.machine.data()?.hostname ?? "Machine" })` needs no annotations. A layout's `head` now reads the layout's own data, not the page's.

Breaking: `defineMeta`, `defineData` and the top-level `meta`, `data`, `search` and `head` exports are gone. `search("page")` is now `query("page")` and returns a `QueryRef` (formerly `SearchRef`), so it no longer collides with the `search` schema. routes.json and the Go side still use `{ "$search": "page" }`. `InferData`, `InferSearch` and `InferContext` read a module's `route`. `RouteModule` has `route?: RouteConfig` in place of `data`, `search` and `head`.

`HeadMeta` is a union of real `<meta>` shapes (`name`, `property`, `http-equiv` with `content`, or `charset`), with common names such as `description`, `og:title` and `twitter:card` autocompleted. `HeadLink` autocompletes `rel` and `as` and takes a fixed set of attributes, so `{ name: "description" }` without `content` or a misspelled `herf` fails to compile. `HeadDescriptor`, `HeadMeta` and `HeadLink` are also exported from the root entry.
