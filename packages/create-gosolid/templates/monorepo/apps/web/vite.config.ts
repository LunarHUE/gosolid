import solid from "@solidjs/vite-plugin";
import { gosolid } from "@lunarhue/gosolid-vite";
import { defineConfig } from "vite";

const addr = "127.0.0.1:8080";

// `vite` is the whole dev loop: open the port it prints. It runs gosolid gen
// on this folder's Go package, builds and starts the server in ../api on
// :8080, rebuilds it when a .go file changes, and proxies pages and /_data
// to it. `dir` is the Go module: the repo root, where go.mod is.
export default defineConfig({
  plugins: [gosolid({ go: { dir: "../..", pkg: "./apps/api", gen: { pkg: "./apps/web" }, addr, args: ["--addr", addr] } }), solid({ ssr: true })],
});
