import solid from "@solidjs/vite-plugin";
import { solidgo } from "@lunarhue/solidgo-vite";
import { defineConfig } from "vite";

const addr = "127.0.0.1:8080";

// `vite` is the dev loop: open :5173. The plugin runs solidgo gen on the
// webui package, builds and starts the Go server on :8080, and rebuilds it
// when a .go file changes. The Go server inherits Vite's environment, so
// `API_URL=http://127.0.0.1:8081 bun run dev` sends its GraphQL to the
// API server `bun run api` starts.
export default defineConfig({
  plugins: [
    solidgo({
      go: { addr, args: ["--addr", addr], gen: "go run github.com/lunarhue/solidgo/go/cmd/solidgo gen --pkg ./webui" },
    }),
    solid({ ssr: true }),
  ],
});
