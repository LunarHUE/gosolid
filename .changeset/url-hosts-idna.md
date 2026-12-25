---
"@lunarhue/gosolid": patch
"@lunarhue/create-gosolid": patch
---

`new URL()` now maps internationalized hosts during SSR as browsers do, so fullwidth, decomposed and soft-hyphen hosts and hosts split with `。` no longer give links to another domain. The Go module now requires `golang.org/x/net` and `golang.org/x/text`. Install or upgrade it with `go get github.com/lunarhue/gosolid/go/...@latest`, which also adds their `go.sum` entries, or run `go mod tidy` after upgrading.
