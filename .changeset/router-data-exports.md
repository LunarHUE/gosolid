---
"@lunarhue/gosolid": minor
---

`@lunarhue/gosolid/data` no longer exports the NDJSON stream plumbing: `parseFrame`, `readNDJSON`, `AbortSignalLike`, `AbortSignalParts`, `ByteStream` and `ByteStreamReader`. Use `createDataClient`, which reads `/_data` for you. `DataStreamError` is still exported, so you can still tell a malformed stream from other failures.
