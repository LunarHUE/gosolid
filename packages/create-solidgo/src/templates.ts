// The files of a new app. Each template is a plain function of the app's
// settings, so the tests can check the exact output without touching disk.
import { readFileSync } from "node:fs";

// This package is released together with @lunarhue/solidgo and
// @lunarhue/solidgo-vite (a "fixed" group in .changeset/config.json), so its
// own version is theirs too. package.json is one folder up from both src/
// and dist/.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion
const own = (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version;

/** What a new app is made from. */
export interface TemplateOptions {
  /** The app's npm name, also its title. */
  readonly name: string;
  /** The Go module path in go.mod. */
  readonly module: string;
  /** Add Tailwind CSS and style the starter routes with it. */
  readonly tailwind: boolean;
}

/**
 * The version ranges a new app depends on. A test keeps the third-party ones
 * in step with the workspace catalog.
 */
export const versions = {
  "@lunarhue/solidgo": `^${own}`,
  "@lunarhue/solidgo-vite": `^${own}`,
  "@solidjs/web": "^2.0.0",
  "@solidjs/vite-plugin": "^3.0.1",
  "@tailwindcss/vite": "^4.3.5",
  "solid-js": "^2.0.0",
  tailwindcss: "^4.3.5",
  typescript: "^7.0.2",
  vite: "^8.3.8",
};

/** The Go module SolidGo's SDK lives in. */
export const goModule = "github.com/lunarhue/solidgo/go";

const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

function pick(names: readonly (keyof typeof versions)[]): Record<string, string> {
  return Object.fromEntries(names.map((name) => [name, versions[name]]));
}

function packageJSON(o: TemplateOptions): string {
  return json({
    name: o.name,
    version: "0.0.0",
    private: true,
    type: "module",
    scripts: {
      dev: "vite",
      build: `go run ${goModule}/cmd/solidgo gen && vite build && go build -o bin/server .`,
      start: "./bin/server",
      typecheck: "tsc -p tsconfig.json",
    },
    dependencies: pick(["@lunarhue/solidgo", "@solidjs/web", "solid-js"]),
    devDependencies: pick([
      "@lunarhue/solidgo-vite",
      "@solidjs/vite-plugin",
      ...(o.tailwind ? (["@tailwindcss/vite", "tailwindcss"] as const) : []),
      "typescript",
      "vite",
    ]),
  });
}

function viteConfig(o: TemplateOptions): string {
  return `import solid from "@solidjs/vite-plugin";
import { solidgo } from "@lunarhue/solidgo-vite";
${o.tailwind ? 'import tailwindcss from "@tailwindcss/vite";\n' : ""}import { defineConfig } from "vite";

const addr = "127.0.0.1:8080";

// \`vite\` is the whole dev loop: open the port it prints. It runs solidgo gen,
// builds and starts the Go server on :8080, rebuilds it when a .go file
// changes, and proxies pages and /_data to it.
export default defineConfig({
  plugins: [solidgo({ go: { addr, args: ["--addr", addr] } }), solid({ ssr: true })${o.tailwind ? ", tailwindcss()" : ""}],
});
`;
}

const tsconfig = json({
  compilerOptions: {
    target: "es2023",
    module: "esnext",
    moduleResolution: "bundler",
    lib: ["es2023", "dom", "dom.iterable"],
    types: ["vite/client"],
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    isolatedModules: true,
    verbatimModuleSyntax: true,
    allowImportingTsExtensions: true,
    jsx: "preserve",
    jsxImportSource: "@solidjs/web",
    rootDirs: ["src/routes", ".solidgo/types"],
  },
  include: ["src", "vite.config.ts", ".solidgo/routes.gen.d.ts"],
});

function goMod(o: TemplateOptions): string {
  return `module ${o.module}

go 1.26
`;
}

function mainGo(o: TemplateOptions): string {
  return `// Command ${o.name} is one Go binary that embeds its Vite build and serves
// pages, /_data and /_client from it.
package main

import (
	"context"
	"embed"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"${goModule}/engine/quickjs"
	"${goModule}/solidgo"
)

// dist holds routes.json, ssr.js and client/ from vite build. A fresh
// checkout has only .gitkeep files here, so the package builds before the
// frontend does.
//
//go:embed all:dist
var dist embed.FS

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, "${o.name}:", err)
		os.Exit(1)
	}
}

func run() error {
	addr := flag.String("addr", "127.0.0.1:8080", "address to listen on")
	flag.Parse()

	// \`vite\` sets SOLIDGO_DEV when it starts this binary. Then the Vite dev
	// server serves the client, routes.json and ssr.js, and dist/ is ignored.
	dev := os.Getenv("SOLIDGO_DEV")
	app, err := solidgo.New(
		solidgo.WithDist(dist),
		solidgo.WithDevProxy(dev),
		solidgo.WithRuntimeFactory(quickjs.Factory(quickjs.Config{})),
		solidgo.WithLogger(solidgo.LoggerConfig{SetDefault: true}),
	)
	if err != nil {
		return err
	}
	defer func() { _ = app.Close() }()
	register(app)

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	var lc net.ListenConfig
	ln, err := lc.Listen(ctx, "tcp", *addr)
	if err != nil {
		return err
	}
	srv := &http.Server{Handler: app, ReadHeaderTimeout: 10 * time.Second}
	go func() {
		<-ctx.Done()
		shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutdown)
	}()
	if dev != "" {
		if err := app.NotifyDevServerReady(ctx); err != nil {
			slog.Warn("telling Vite the server is up", "err", err)
		}
	} else {
		slog.Info("listening", "addr", "http://"+ln.Addr().String(), "build", app.BuildID())
	}
	if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}
`;
}

function appGo(o: TemplateOptions): string {
  return `package main

import (
	"context"
	"runtime"

	"${goModule}/solidgo"
)

// SiteInfo is what the home page shows.
type SiteInfo struct {
	Name      string \`json:"name"\`
	GoVersion string \`json:"goVersion"\`
}

// register adds the app's capabilities. solidgo gen reads these calls and
// writes their types to src/capabilities.gen.ts, so cap("site.info", {}) in
// a route knows what it returns.
func register(app *solidgo.App) {
	app.Handle("site.info", solidgo.NewLoaderNoInput(func(context.Context) (SiteInfo, error) {
		return SiteInfo{Name: ${JSON.stringify(o.name)}, GoVersion: runtime.Version()}, nil
	}))
}
`;
}

const appCSS = `@import "tailwindcss";
`;

function appTSX(o: TemplateOptions): string {
  if (!o.tailwind) {
    return `import { RouterView } from "@lunarhue/solidgo/router";

// Both generated entries render this inside the router, so the server's tree
// and the browser's match.
export default function App() {
  return <RouterView fallback={<p>Loading…</p>} />;
}
`;
  }
  return `import { RouterView } from "@lunarhue/solidgo/router";
// The stylesheet is imported for its side effect.
import "./app.css";

// Both generated entries render this inside the router, so the server's tree
// and the browser's match. Importing app.css here puts Tailwind on every page.
export default function App() {
  return <RouterView fallback={<p class="p-8 text-sm text-zinc-500">Loading…</p>} />;
}
`;
}

function layoutTSX(o: TemplateOptions): string {
  const c = (classes: string): string => (o.tailwind ? ` class="${classes}"` : "");
  return `import { Link } from "@lunarhue/solidgo/router";
import type { LayoutProps } from "./$types";

// Wraps every page. Add Go middleware with defineMeta to run it on each one.
export default function RootLayout(props: LayoutProps) {
  return (
    <div${c("min-h-screen bg-zinc-50 text-zinc-900")}>
      <header${c("border-b border-zinc-200 bg-white")}>
        <nav${c("mx-auto flex max-w-3xl gap-4 px-6 py-4 text-sm font-medium")}>
          <Link to="/"${c("hover:text-zinc-600")}>Home</Link>
        </nav>
      </header>
      <main${c("mx-auto max-w-3xl px-6 py-10")}>{props.children}</main>
    </div>
  );
}
`;
}

function pageTSX(o: TemplateOptions): string {
  const c = (classes: string): string => (o.tailwind ? ` class="${classes}"` : "");
  return `import { cap, defineData } from "@lunarhue/solidgo";
import type { PageProps } from "./$types";

// Go runs the site.info loader from app.go before the page renders, on the
// server for the first load and through /_data after that.
export const data = defineData({
  site: cap("site.info", {}),
});

export const head = (props: PageProps) => ({
  title: props.data.site.data()?.name ?? ${JSON.stringify(o.name)},
});

export default function HomePage(props: PageProps) {
  return (
    <section${c("space-y-4")}>
      <h1${c("text-3xl font-semibold tracking-tight")}>{props.data.site.data()?.name ?? "Loading…"}</h1>
      <p${c("text-zinc-600")}>Rendered by Go {props.data.site.data()?.goVersion}.</p>
      <p${c("text-zinc-600")}>
        Edit <code${c("rounded bg-zinc-200 px-1")}>src/routes/page.tsx</code> or <code${c("rounded bg-zinc-200 px-1")}>app.go</code> and save.
      </p>
    </section>
  );
}
`;
}

function notFoundTSX(o: TemplateOptions): string {
  const c = (classes: string): string => (o.tailwind ? ` class="${classes}"` : "");
  return `export const head = () => ({ title: "Not found" });

// Go answers 404 with this page for any path no route matches, and the
// router shows it for an SPA navigation it can't match.
export default function NotFoundPage() {
  return (
    <section${c("space-y-2")}>
      <h1${c("text-2xl font-semibold")}>Not found</h1>
      <p${c("text-zinc-600")}>There is no page here.</p>
    </section>
  );
}
`;
}

const gitignore = `node_modules/
bin/
.solidgo/
# Written by solidgo gen from the Go registrations in app.go.
src/capabilities.gen.ts
# The Vite build. The .gitkeep files let go build embed dist/ before it exists.
dist/*
!dist/.gitkeep
!dist/client/
dist/client/*
!dist/client/.gitkeep
`;

function readme(o: TemplateOptions): string {
  return `# ${o.name}

A [SolidGo](https://github.com/LunarHUE/solidgo) app: Solid 2 pages rendered
by one Go binary.

## Develop

\`\`\`sh
go get ${goModule}@latest
bun install
bun run dev
\`\`\`

\`bun run dev\` starts Vite, which builds and runs the Go server and rebuilds
it when a \`.go\` file changes. Open the URL Vite prints.

- \`app.go\` registers the Go loaders pages read with \`cap()\`.
- \`src/routes/\` holds the pages: \`page.tsx\` is \`/\`, \`layout.tsx\` wraps
  every page, and \`not-found.tsx\` answers paths no route matches.

## Build

\`\`\`sh
bun run build
bun run start
\`\`\`

\`bun run build\` writes \`bin/server\`, a single binary with the frontend
embedded. It needs no Node or Bun at runtime.
`;
}

/** Every file of a new app, by path relative to its folder. */
export function templateFiles(o: TemplateOptions): Record<string, string> {
  const files: Record<string, string> = {
    ".gitignore": gitignore,
    "README.md": readme(o),
    "go.mod": goMod(o),
    "main.go": mainGo(o),
    "app.go": appGo(o),
    "dist/.gitkeep": "",
    "dist/client/.gitkeep": "",
    "package.json": packageJSON(o),
    "tsconfig.json": tsconfig,
    "vite.config.ts": viteConfig(o),
    "src/app.tsx": appTSX(o),
    "src/routes/layout.tsx": layoutTSX(o),
    "src/routes/page.tsx": pageTSX(o),
    "src/routes/not-found.tsx": notFoundTSX(o),
  };
  if (o.tailwind) files["src/app.css"] = appCSS;
  return files;
}
