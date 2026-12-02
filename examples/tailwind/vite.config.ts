import solid from "@solidjs/vite-plugin";
import { gosolid } from "@lunarhue/gosolid-vite";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

const addr = "127.0.0.1:8090";

// `vite` runs the Go server on :8090 and proxies to it, so open :5173.
// Tailwind compiles src/app.css. In dev the server-rendered page links it as
// /src/app.css?direct, so a full reload paints styled; `vite build` hashes
// it under /_client/assets/ and Go serves it as immutable.
export default defineConfig({
  plugins: [gosolid({ go: { addr, args: ["--addr", addr] } }), solid({ ssr: true }), tailwindcss()],
});
