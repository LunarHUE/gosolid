import solid from "@solidjs/vite-plugin";
import { solidgo } from "@lunarhue/solidgo-vite";
import { defineConfig } from "vite";

export default defineConfig(({ command }) => ({
  plugins: [solidgo(), solid({ ssr: true })],
  // Go serves dist/client at /_client/. In dev, Go proxies Vite's own paths.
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
