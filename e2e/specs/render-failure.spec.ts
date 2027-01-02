// Renders that fail before the shell, in a production build: Go answers 500
// and logs the cause, while an ordinary error under error.tsx stays a 200 and
// streaming still works. The spec builds an app of its own, since Solid's
// production build hides error messages from boundaries and its dev build
// doesn't.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { freePort, startBinary, type StartedServer } from "../support.ts";

const EXAMPLE = join(import.meta.dirname, "..", "..", "examples", "tailwind");

const thrower = (body: string): string => `export default () => {
  ${body}
};
`;
const RECURSE = "const recurse = (n) => recurse(n + 1) + 1;";
const withItem = (page: string): string => `import { call, defineRoute } from "@lunarhue/gosolid";
export const route = defineRoute({ data: { item: call("item.get", {}) } });
${page}`;
const ERROR_PAGE = `export default (props) => <p id="failure">error.tsx: {props.error.message}</p>;
`;

const files: Readonly<Record<string, string>> = {
  "main.go": `package main

import (
	"bytes"
	"context"
	"embed"
	"errors"
	"flag"
	"log"
	"log/slog"
	"net/http"
	"sync"
	"time"

	"github.com/lunarhue/gosolid/go/engine/quickjs"
	"github.com/lunarhue/gosolid/go/gosolid"
)

//go:embed all:dist
var dist embed.FS

// logs keeps what the app logged since the last GET /__logs.
type logs struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (l *logs) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.buf.Write(p)
}

func (l *logs) ServeHTTP(w http.ResponseWriter, _ *http.Request) {
	l.mu.Lock()
	defer l.mu.Unlock()
	_, _ = l.buf.WriteTo(w)
}

func main() {
	addr := flag.String("addr", "", "")
	flag.Parse()
	out := &logs{}
	app, err := gosolid.New(
		gosolid.WithDist(dist),
		gosolid.WithRuntimeFactory(quickjs.Factory(quickjs.Config{})),
		gosolid.WithLogger(gosolid.LoggerConfig{Handler: slog.NewTextHandler(out, nil)}),
	)
	if err != nil {
		log.Fatal(err)
	}
	app.Handle("item.get", gosolid.NewLoaderNoInput(func(context.Context) (string, error) {
		time.Sleep(100 * time.Millisecond)
		return "loaded", nil
	}))
	app.Handle("item.broken", gosolid.NewLoaderNoInput(func(context.Context) (string, error) {
		return "", errors.New("db password is hunter2")
	}))
	mux := http.NewServeMux()
	mux.Handle("/__logs", out)
	mux.Handle("/", app)
	log.Fatal(http.ListenAndServe(*addr, mux))
}
`,
  "vite.config.ts": `import solid from "@solidjs/vite-plugin";
import { gosolid } from "@lunarhue/gosolid-vite";
import { defineConfig } from "vite";
export default defineConfig({ plugins: [gosolid(), solid({ ssr: true })] });
`,
  "src/routes/layout.tsx": `export default (props) => <main>{props.children}</main>;
`,
  "src/routes/page.tsx": `export default () => <p>home</p>;
`,
  "src/routes/null/page.tsx": thrower("throw null;"),
  "src/routes/undefined/page.tsx": thrower("throw undefined;"),
  // Many small objects, so nothing is left for the Error either.
  "src/routes/oom/page.tsx": thrower("let list = null; while (true) list = { list };"),
  // Over the default MaxOutputBytes of 4 MiB.
  "src/routes/large/page.tsx": `export default () => <p>{"x".repeat(6_000_000)}</p>;
`,
  "src/routes/late/page.tsx": withItem(`import { Loading } from "solid-js";
export default (props) => <Loading fallback={<p>waiting</p>}><p id="value">{props.data.item.data()}</p></Loading>;
`),
  "src/routes/guarded/error.tsx": ERROR_PAGE,
  "src/routes/guarded/throw/page.tsx": thrower('throw new Error("secret detail");'),
  "src/routes/guarded/recurse/page.tsx": thrower(`${RECURSE} return <p>{recurse(0)}</p>;`),
  // The overflow comes after the render has waited for a loader.
  "src/routes/guarded/recurse-loaded/page.tsx": withItem(`export default (props) => {
  ${RECURSE}
  return <p>{props.data.item.data() === "loaded" ? recurse(0) : "waiting"}</p>;
};
`),
  "src/routes/guarded/nested/error.tsx": ERROR_PAGE,
  "src/routes/guarded/nested/page.tsx": thrower(`${RECURSE} return <p>{recurse(0)}</p>;`),
  "src/routes/guarded/own/page.tsx": `import { Errored } from "solid-js";
const Broken = () => { ${RECURSE} return <p>{recurse(0)}</p>; };
export default () => <Errored fallback={(error) => <p id="own">own: {error().message}</p>}><Broken /></Errored>;
`,
  "src/routes/guarded/rethrown/page.tsx": `import { Errored } from "solid-js";
const Broken = () => { ${RECURSE} return <p>{recurse(0)}</p>; };
export default () => <Errored fallback={(error) => { throw error(); }}><Broken /></Errored>;
`,
  "src/routes/guarded/load-fail/page.tsx": `import { call, defineRoute } from "@lunarhue/gosolid";
export const route = defineRoute({ data: { item: call("item.broken", {}) } });
export default (props) => <p>{props.data.item.data()}</p>;
`,
};

test.describe("renders that fail before the shell in a production build", () => {
  // One worker, so the app builds once and one test's logs stay its own.
  test.describe.configure({ mode: "serial" });

  let app = "";
  let server: StartedServer | undefined;

  test.beforeAll(async () => {
    test.setTimeout(180_000);
    // Inside the example, so packages and the Go module resolve from it.
    app = mkdtempSync(join(EXAMPLE, ".e2e-render-failure-"));
    cpSync(join(EXAMPLE, "package.json"), join(app, "package.json"));
    writeFileSync(join(app, "tsconfig.json"), JSON.stringify({ extends: "../tsconfig.json" }));
    for (const [file, text] of Object.entries(files)) {
      const path = join(app, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    }
    execFileSync(join(EXAMPLE, "node_modules", ".bin", "vite"), ["build"], { cwd: app, stdio: "pipe" });
    const binary = join(app, "bin", process.platform === "win32" ? "server.exe" : "server");
    execFileSync("go", ["build", "-o", binary, `./${basename(app)}`], { cwd: EXAMPLE, stdio: "pipe" });
    server = await startBinary(binary, await freePort(), "/");
  });

  test.afterAll(async () => {
    await server?.stop();
    if (app !== "") rmSync(app, { recursive: true, force: true });
  });

  async function load(request: APIRequestContext, path: string): Promise<{ readonly status: number; readonly body: string; readonly logs: string }> {
    const url = server?.url ?? "";
    await request.get(`${url}/__logs`);
    const response = await request.get(`${url}${path}`);
    const body = await response.text();
    return { status: response.status(), body, logs: await (await request.get(`${url}/__logs`)).text() };
  }

  for (const [path, cause] of [
    ["/null", "out of memory"],
    ["/undefined", "threw null or undefined"],
    ["/oom", "out of memory"],
    ["/large", "render output limit exceeded"],
    ["/guarded/recurse", "Maximum call stack size exceeded"],
    ["/guarded/recurse-loaded", "Maximum call stack size exceeded"],
    ["/guarded/nested", "Maximum call stack size exceeded"],
    ["/guarded/rethrown", "Maximum call stack size exceeded"],
  ] as const) {
    test(`${path} answers 500 and logs why`, async ({ request }) => {
      const { status, body, logs } = await load(request, path);
      expect({ status, body }).toEqual({ status: 500, body: "Internal Server Error\n" });
      expect(logs).toContain("gosolid: render failed");
      expect(logs).toContain(cause);
      // The engine that failed is replaced.
      expect((await load(request, "/")).body).toContain("home");
    });
  }

  test("an ordinary error still renders error.tsx, without its message", async ({ request }) => {
    const { status, body } = await load(request, "/guarded/throw");
    expect(status).toBe(200);
    expect(body).toMatch(/error\.tsx: [^\n]*Internal Server Error[^\n]*<\/p>/);
    expect(body).not.toContain("secret detail");
  });

  test("a failed loader still renders error.tsx with a 500", async ({ request }) => {
    const { status, body } = await load(request, "/guarded/load-fail");
    expect(status).toBe(500);
    expect(body).toContain('id="failure"');
    expect(body).not.toContain("hunter2");
  });

  test("a page's own <Errored> still handles a stack overflow, without its message", async ({ request }) => {
    const { status, body } = await load(request, "/guarded/own");
    expect(status).toBe(200);
    expect(body).toContain('id="own"');
    expect(body).toContain("Internal Server Error");
    expect(body).not.toContain("call stack");
  });

  test("a page still streams its fallback before its value", async ({ request }) => {
    const { status, body } = await load(request, "/late");
    expect(status).toBe(200);
    expect(body.startsWith("<!DOCTYPE html><html")).toBe(true);
    expect(body.indexOf("waiting")).toBeGreaterThan(0);
    expect(body.indexOf('id="value"')).toBeGreaterThan(body.indexOf("waiting"));
    expect(body).toContain("</html>");
  });
});
