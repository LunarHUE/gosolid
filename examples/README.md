# Examples

Each example is a complete app: a Go module with its own `go.mod` that embeds a Vite build of its `src/routes`.

- [basic](basic) has public and signed-in route groups, Go auth middleware, a fast and a slow streaming loader, search params, a leave guard and `head`. The end-to-end suite in `e2e/` runs against its binary.
- [tailwind](tailwind) styles the app with Tailwind CSS v4 through `@tailwindcss/vite`, painted styled on the first load in dev and production.
- [peek-graphql](peek-graphql) opens detail pages in stacked peek drawers kept in `?p=`, loads every route through a GraphQL server function, and runs its backend either in process or behind an HTTP API. It has its own Playwright suite.
