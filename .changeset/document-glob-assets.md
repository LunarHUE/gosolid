---
"@lunarhue/gosolid-vite": patch
---

Emit the assets and stylesheets that the root layout's `Document` reaches through an eager `import.meta.glob`, in its own body or in a component only it renders. In production their URLs were 404s.
