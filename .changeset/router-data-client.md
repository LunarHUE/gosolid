---
"@lunarhue/gosolid": minor
---

Add the `/_data` client, in the new `@lunarhue/gosolid/data` entry so apps that don't use it pay nothing for it. `createDataClient` reads a route's NDJSON stream and settles each `DataRead` as its frame arrives, before the stream closes. A new `load()` aborts the request still running and drops its late frames. When the `X-Build-ID` header or the `match` frame names another build, the client calls `onVersionSkew`, which by default loads the page in full; `withChunkSkewFallback` does the same for a route chunk whose `import()` fails. `redirect` and `status` frames go to `onRedirect` and `onStatus`, a failed key reports its error code and safe message and can `retry()`, and `seed()` fills a key the server already rendered without a request. `readNDJSON` and `parseFrame` are exported for reading the stream directly; they reject any line that breaks the contract with a `DataStreamError`.
