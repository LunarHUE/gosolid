import solid from "@solidjs/vite-plugin";
import { solidgo } from "@lunarhue/solidgo-vite";
import { defineConfig } from "vite";

const addr = "127.0.0.1:8080";

export default defineConfig(({ command }) => ({
  // `vite` is the whole dev loop: open it on :5173. It runs solidgo gen,
  // builds and starts the Go server on :8080 with SOLIDGO_DEV pointing back
  // at Vite, rebuilds it when a .go file changes, and proxies pages, /_data
  // and the login form to it.
  plugins: [solidgo({ go: { addr, args: ["--addr", addr] } }), solid({ ssr: true })],
  // Go serves dist/client at /_client/.
  base: command === "build" ? "/_client/" : "/",
  environments: {
    client: {
      build: {
        // A fixed name, so the server entry can point at it. Go revalidates
        // it with its ETag; the hashed chunks under assets/ are immutable.
        rolldownOptions: { output: { entryFileNames: "client.js" } },
      },
    },
  },
}));
