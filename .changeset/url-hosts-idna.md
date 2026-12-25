---
"@lunarhue/gosolid": patch
---

`new URL()` now maps internationalized hosts during SSR as browsers do, so fullwidth, decomposed and soft-hyphen hosts and hosts split with `。` no longer give links to another domain. The Go module now requires `golang.org/x/net` and `golang.org/x/text`. `go get github.com/lunarhue/gosolid/go@latest` adds both to your `go.mod` and `go.sum`.

When Go 1.26 builds the app, `new URL()` throws a `TypeError` during SSR for a host with U+1806 (Mongolian todo soft hyphen) or a character added in Unicode 15.1 or later, though browsers accept it. Go 1.27 has the Unicode 17 tables and accepts these hosts.
