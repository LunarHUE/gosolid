import solid from "@solidjs/vite-plugin";
import { gosolid } from "@lunarhue/gosolid-vite";
import { defineConfig } from "vite";

const addr = "127.0.0.1:8080";

// `vite` is the whole dev loop: open it on :5173. It runs gosolid gen, builds
// and starts the Go server on :8080 with GOSOLID_DEV pointing back at Vite,
// rebuilds it when a .go file changes, and proxies pages, /_data and the
// login form to it. The plugin generates the route table and both entries,
// and `vite build` builds the client under /_client/ for Go to serve.
export default defineConfig({
  plugins: [gosolid({ go: { addr, args: ["--addr", addr] } }), solid({ ssr: true })],
});
