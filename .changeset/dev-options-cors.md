---
"@lunarhue/gosolid-vite": patch
---

The README now says that Vite answers `OPTIONS` requests itself in dev, so Go's `OPTIONS` and CORS handling doesn't run there. Set `server: { cors: false }` in `vite.config.ts` to send them to Go.
