import solid from "@solidjs/vite-plugin";
import { solidgo } from "@lunarhue/solidgo-vite";
import { defineConfig } from "vite";

const addr = "127.0.0.1:8080";

// `vite` is the whole dev loop: open the port it prints. It runs solidgo gen,
// builds and starts the Go server on :8080, rebuilds it when a .go file
// changes, and proxies pages and /_data to it.
export default defineConfig({
  plugins: [solidgo({ go: { addr, args: ["--addr", addr] } }), solid({ ssr: true })],
});
