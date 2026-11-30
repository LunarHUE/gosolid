# peek-graphql

Not written yet. This app will show two things the router core leaves to userland:

- a peek drawer, built on `<RouterView>` and `app.ResolveViews`, that opens a detail page over the list and can be promoted to a full page without fetching again
- a GraphQL capability adapter in Go, with a client capability that seeds the GraphQL cache from the `/_data` stream
