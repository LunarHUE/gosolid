---
"@lunarhue/gosolid-vite": patch
---

GS104 catches browser globals read through a TypeScript cast or non-null assertion, such as `(window as any).name` and `window!.name`. With `ssrGlobals: "error"`, a build that passed before can now fail on one of these reads.

GS104 no longer reports re-exported names, names bound by loops, `switch` blocks, enums and class expressions, or reads behind a guard such as `isServer || compact ? "" : window.name`.

A `.server` import that only the root layout's `Document` reads no longer fails with GS102 when its name also appears in a string, a comment, JSX text, a type or a property name elsewhere in the layout.
