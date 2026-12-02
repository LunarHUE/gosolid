---
"@lunarhue/gosolid-vite": patch
---

Type a route's `context` by the rule its `meta` gives each middleware. `.gosolid/context.gen.d.ts` now re-exports `InferContext` from `@lunarhue/gosolid` instead of its own copy, which took the union of every rule's context. A page under an `auth: { session: "optional" }` layout that sets `session: "required"` got `viewer: Viewer | null`; it now gets `Viewer`.
