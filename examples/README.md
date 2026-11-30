# Examples

Each example will be a complete app: a Go module with its own `go.mod` that embeds a Vite build of its `src/routes`. They are placeholders for now.

- [basic](basic) is one layout, an index page and a detail page backed by a Go loader.
- [peek-graphql](peek-graphql) opens detail pages in a stacked peek drawer and loads them through a GraphQL capability.

The end-to-end suite in `e2e/` will build and run these binaries.
