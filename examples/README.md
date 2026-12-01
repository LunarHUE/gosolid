# Examples

Each example is a complete app: a Go module with its own `go.mod` that embeds a Vite build of its `src/routes`.

- [basic](basic) has public and signed-in route groups, Go auth middleware, a fast and a slow streaming loader, search params, a leave guard and `head`. The end-to-end suite in `e2e/` runs against its binary.
- [peek-graphql](peek-graphql) will open detail pages in a stacked peek drawer and load them through a GraphQL capability. It isn't written yet.
