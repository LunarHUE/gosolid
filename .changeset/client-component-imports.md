---
"@lunarhue/gosolid": minor
"@lunarhue/gosolid-vite": minor
"@lunarhue/create-gosolid": minor
---

A default import of a `*.client.tsx` component, `import Chart from "./Chart.client"`, is now a `clientOnly()` component in modules that run on both sides: it takes an optional `fallback`, has `Chart.preload()`, and stays out of `ssr.js`. In a `*.client` module or the client entry the import stays static, with the same props and `preload()`. Update `@lunarhue/gosolid` and `@lunarhue/gosolid-vite` together. The plugin writes a `*.d.client.ts` file beside each component for its types, so set `"allowArbitraryExtensions": true` in `tsconfig.json` and add `*.d.client.ts` to `.gitignore`. New apps have both. Set `clientBoundaries: false` to keep the old behavior.
