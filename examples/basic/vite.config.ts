import solid from "@solidjs/vite-plugin";
import { solidgo } from "@lunarhue/solidgo-vite";
import { defineConfig } from "vite";

export default defineConfig(({ command }) => ({
  // In dev, Vite is in front: open it on :5173, and it proxies pages, /_data
  // and the login form to the Go server solidgo dev runs on :8080.
  plugins: [solidgo({ goServer: "http://127.0.0.1:8080" }), solid({ ssr: true })],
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
