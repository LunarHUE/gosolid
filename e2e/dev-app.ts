// A small app the dev server specs write to disk, with a cold Vite cache and
// @lunarhue/gosolid copied into node_modules the way an install leaves it.
// The examples link it to packages/router instead, which Vite serves as
// source and never pre-bundles.
import { spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { freePort, startBinary, TAILWIND_DEV_BINARY } from "./support.ts";

const REPO = join(import.meta.dirname, "..");
const INSTALLED = join(REPO, "examples", "tailwind", "node_modules");

/** A running dev app: Vite in front, and a Go server behind it that Vite doesn't manage. */
export interface DevApp {
  /** The Vite dev server, which proxies to Go. */
  readonly vite: string;
  /** The Go server, which forwards Vite's paths to it. */
  readonly go: string;
  /** What Vite printed so far. */
  readonly output: () => string;
  stop(): Promise<void>;
}

/** Writes an app of `files` and starts it. `gosolidOptions` is the source of the options `gosolid()` gets. */
export async function startDevApp(files: Readonly<Record<string, string>>, gosolidOptions = ""): Promise<DevApp> {
  const apps = join(import.meta.dirname, ".apps");
  mkdirSync(apps, { recursive: true });
  const dir = mkdtempSync(join(apps, "app-"));
  const write = (file: string, content: string): void => {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), content);
  };
  write("package.json", JSON.stringify({ name: "dev-app", private: true, type: "module", dependencies: { "@lunarhue/gosolid": "*", "@solidjs/web": "*", "solid-js": "*" } }));
  write("tsconfig.json", JSON.stringify({ compilerOptions: { jsx: "preserve", jsxImportSource: "@solidjs/web", module: "esnext", moduleResolution: "bundler" } }));
  write(
    "vite.config.ts",
    `import solid from "@solidjs/vite-plugin";\nimport { gosolid } from "@lunarhue/gosolid-vite";\nexport default { plugins: [solid({ ssr: true }), gosolid(${gosolidOptions})] };\n`,
  );
  for (const [file, content] of Object.entries(files)) write(file, content);
  for (const name of ["@lunarhue/gosolid-vite", "@solidjs/vite-plugin", "@solidjs/web", "solid-js", "vite"]) {
    mkdirSync(dirname(join(dir, "node_modules", name)), { recursive: true });
    symlinkSync(realpathSync(join(INSTALLED, name)), join(dir, "node_modules", name), "dir");
  }
  for (const file of ["package.json", "dist"]) {
    cpSync(join(REPO, "packages", "router", file), join(dir, "node_modules", "@lunarhue", "gosolid", file), { recursive: true });
  }

  const [vitePort, goPort] = await Promise.all([freePort(), freePort()]);
  const url = `http://127.0.0.1:${vitePort}`;
  let output = "";
  const vite = spawn(process.execPath, [join(dir, "node_modules", "vite", "bin", "vite.js"), "--port", String(vitePort), "--strictPort", "--host", "127.0.0.1"], {
    cwd: dir,
    env: { ...process.env, GOSOLID_GO_SERVER: `http://127.0.0.1:${goPort}`, NO_COLOR: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  vite.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
  vite.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
  const exited = new Promise<void>((resolve) => vite.once("close", () => resolve()));
  const stopVite = async (): Promise<void> => {
    vite.kill("SIGTERM");
    await exited;
    rmSync(dir, { recursive: true, force: true });
  };
  try {
    // Answers once both are up. No page is loaded yet, so the browser's first visit is a cold one.
    const go = await startBinary(TAILWIND_DEV_BINARY, goPort, "/@vite/client", { GOSOLID_DEV: url });
    return {
      vite: url,
      go: go.url,
      output: () => output,
      async stop() {
        await go.stop();
        await stopVite();
      },
    };
  } catch (error) {
    await stopVite();
    throw new Error(`the dev app didn't start:\n${output}`, { cause: error });
  }
}
