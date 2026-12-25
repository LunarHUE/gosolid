---
"@lunarhue/gosolid-vite": patch
---

Stack frames of a failed server render in dev show paths from the app root, such as `src/routes/page.tsx:2:13`, whatever `outDir` is. They used to start with `../`. A file outside the app root gets its absolute path.
