// Real builds, checking the list Go caches files by against what was written.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createBuilder, type InlineConfig, type Plugin, type Rolldown } from "vite";
import * as v from "valibot";
import { afterEach, describe, expect, it } from "vitest";
import { HASHED_ASSETS_FILE, type HashedAssets } from "./hashed-assets.js";
import { gosolid } from "./index.js";

const listSchema: v.GenericSchema<HashedAssets> = v.strictObject({ version: v.literal(1), hashed: v.array(v.string()) });
const readList = (file: string | URL): readonly string[] => v.parse(listSchema, JSON.parse(readFileSync(file, "utf8"))).hashed;

const files: Record<string, string> = {
  "public/assets/pub.svg": "<svg/>",
  "public/assets/pub-BQDZ5bfZ.svg": "<svg/>",
  "public/assets/my-homepage.svg": "<svg/>",
  "src/entry-server.ts": "export {};\n",
  "src/entry-client.ts": [
    `import "./entry.css";`,
    `import data from "./data.bin?url";`,
    `import copy from "./copy.bin?url";`,
    `import pub from "/assets/pub.svg";`,
    `const worker = new Worker(new URL("./user-settings.ts", import.meta.url), { type: "module" });`,
    `Object.assign(globalThis, { data, copy, pub, worker, lazy: () => import("./lazy") });`,
    "",
  ].join("\n"),
  "src/lazy.ts": `import "./lazy.css";\nconsole.log("lazy");\n`,
  "src/entry.css": `body { background: url("./logo.png"); }\n`,
  "src/lazy.css": "a { color: red; }\n",
  "src/logo.png": "logo",
  "src/data.bin": "data",
  // The same bytes, which the bundler writes once.
  "src/copy.bin": "data",
  "src/user-settings.ts": [
    `import own from "./worker.bin?url";`,
    `const nested = new Worker(new URL("./nested.ts", import.meta.url), { type: "module" });`,
    `void import("./worker-chunk");`,
    `postMessage([own, nested]);`,
    "",
  ].join("\n"),
  "src/worker.bin": "worker data",
  "src/worker-chunk.ts": `console.log("worker chunk");\n`,
  "src/nested.ts": "postMessage(1);\n",
};

const publicFiles = ["assets/my-homepage.svg", "assets/pub-BQDZ5bfZ.svg", "assets/pub.svg"];

type Output = Rolldown.OutputOptions;
const templates = (chunks: string, assets: string): Output => ({
  entryFileNames: `assets/${chunks}.js`,
  chunkFileNames: `assets/${chunks}.js`,
  assetFileNames: `assets/${assets}[extname]`,
});

const generated = (written: readonly string[]): string[] => written.filter((file) => !publicFiles.includes(file));
// File names with their hashes, of `length` characters, left out.
const plain = (names: readonly string[], length = 8): string[] => names.map((name) => name.replace(new RegExp(`-[\\w-]{${length}}(?=\\.\\w+$)`), ""));

// Every way to end up with a name of the plugin's choice for a file the
// bundler hashed. "homepage" is as long as a hash.
type Order = "pre" | "post" | null;
const renames = (["pre", null, "post"] as const).flatMap((order) => ["stable", "production", "homepage"].map((suffix) => ({ order, suffix })));
const renamer = (order: Order, suffix: string, worker: boolean, reemit = false): Plugin => ({
  name: "renamer",
  // Ahead of the plugin's own, wherever that is.
  enforce: "pre",
  generateBundle: {
    order,
    handler(_output, bundle) {
      if (this.environment.config.isWorker !== worker) return;
      for (const output of Object.values(bundle)) {
        const old = output.fileName;
        const base = /^assets\/(logo|data|lazy|style|worker-chunk|worker)[-.].*(\.\w+)$/.exec(old);
        if (base === null) continue;
        const fileName = `assets/${base[1] ?? ""}-${suffix}${base[2] ?? ""}`;
        if (!reemit) output.fileName = fileName;
        else if (output.type === "asset" && output.names[0] !== undefined) {
          Reflect.deleteProperty(bundle, old);
          this.emitFile({ type: "asset", name: output.names[0], fileName, source: output.source });
        }
      }
    },
  },
});
const custom = templates("[name].[hash:12]", "[name].[hash:6]");
interface Built {
  readonly written: readonly string[];
  readonly hashed: readonly string[];
}
// What a build with a renamer listed, against what it should have.
const renamed = ({ written, hashed }: Built, suffix: string, names: readonly string[]): { missing: string[]; hashed: readonly string[]; expected: string[] } => ({
  missing: names.map((name) => `assets/${name.replace(".", `-${suffix}.`)}`).filter((file) => !written.includes(file)),
  hashed,
  expected: generated(written).filter((file) => !file.includes(`-${suffix}.`)),
});

describe("the list of hashed assets", () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  // What a build wrote under assets/ and what it listed, in order.
  const build = async (main?: Output, worker?: Output, config: InlineConfig = {}): Promise<{ written: string[]; hashed: readonly string[] }> => {
    const root = mkdtempSync(join(tmpdir(), "gosolid-hashed-"));
    roots.push(root);
    for (const [file, content] of Object.entries(files)) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), content);
    }
    const builder = await createBuilder({
      root,
      configFile: false,
      logLevel: "silent",
      ...config,
      plugins: [gosolid({ ssrEntry: "src/entry-server.ts", clientEntry: "src/entry-client.ts" }), ...(config.plugins ?? [])],
      worker: { format: "es", ...config.worker, ...(worker === undefined ? {} : { rolldownOptions: { output: worker } }) },
      build: { assetsInlineLimit: 0, ...config.build, ...(main === undefined ? {} : { rolldownOptions: { output: main } }) },
    });
    const client = builder.environments.client;
    if (client === undefined) throw new Error("no client environment");
    await builder.build(client);
    const dist = join(root, "dist/client");
    const written = readdirSync(join(dist, "assets")).map((file) => `assets/${file}`);
    written.sort();
    return { written, hashed: readList(join(dist, HASHED_ASSETS_FILE)) };
  };
  const mainFiles = ["entry-client.css", "entry-client.js", "lazy.css", "lazy.js", "logo.png"].map((file) => `assets/${file}`);
  const workerFiles = ["nested.js", "user-settings.js", "worker-chunk.js", "worker.bin"].map((file) => `assets/${file}`);

  it("has the shape of the contract fixture Go reads", () => {
    expect(readList(new URL("../../../contract/hashed-assets.json", import.meta.url))).toContain("assets/main-BQDZ5bfZ.js");
  });

  it("has every generated file by default, and no copy from public/", async () => {
    const { written, hashed } = await build();
    expect(written).toEqual(expect.arrayContaining(publicFiles));
    expect(hashed).toEqual(generated(written));
    expect(plain(hashed)).toEqual(expect.arrayContaining([...mainFiles, ...workerFiles]));
    // data.bin and copy.bin are one file.
    expect(hashed).toHaveLength(mainFiles.length + workerFiles.length + 1);
  }, 30_000);

  it("has the one stylesheet of a build with cssCodeSplit: false, and no source maps", async () => {
    const { written, hashed } = await build(undefined, undefined, { build: { cssCodeSplit: false, sourcemap: true } });
    expect(plain(hashed)).toContain("assets/style.css");
    expect(written.some((file) => file.endsWith(".map"))).toBe(true);
    expect(hashed).toEqual(generated(written).filter((file) => !file.endsWith(".map")));
  }, 30_000);

  it.each(["[name]", "[name]-production", "[name].20261201", "[name]-BQDZ5bfZ"])("is empty when every name is %s", async (name) => {
    const output = templates(name, name);
    const { written, hashed } = await build(output, output);
    expect(written).toContain(`assets/${name.replace("[name]", "user-settings")}.js`);
    expect(generated(written).length).toBeGreaterThan(8);
    expect(hashed).toEqual([]);
  }, 30_000);

  it("tells the worker's names from the page's", async () => {
    const page = await build(undefined, templates("[name]-production", "[name]-production"));
    expect(page.hashed).toEqual(generated(page.written).filter((file) => !file.includes("-production")));
    expect(plain(page.hashed)).toEqual(expect.arrayContaining(mainFiles));

    const worker = await build(templates("[name]-production", "[name]-production"));
    expect(worker.hashed).toEqual(generated(worker.written).filter((file) => !file.includes("-production")));
    expect(new Set(plain(worker.hashed))).toEqual(new Set(workerFiles));
  }, 30_000);

  it("tells chunk names from asset names", async () => {
    const chunks = await build(templates("[name]-[hash]", "[name]-production"), templates("[name]-[hash]", "[name]-production"));
    expect(chunks.hashed).toEqual(chunks.written.filter((file) => file.endsWith(".js")));
    const assets = await build(templates("[name]-production", "[hash]"), templates("[name]-production", "[hash]"));
    expect(assets.hashed).toEqual(generated(assets.written).filter((file) => !file.endsWith(".js")));
  }, 30_000);

  it("follows names a function gives", async () => {
    const output: Output = {
      entryFileNames: () => "assets/[name]-production.js",
      chunkFileNames: () => "assets/[name]-[hash:12].js",
      assetFileNames: ({ names }) => (names.some((name) => name.endsWith(".css")) ? "assets/[name]-production[extname]" : "assets/[name]-[hash:12][extname]"),
    };
    const { written, hashed } = await build(output, output);
    expect(hashed).toEqual(generated(written).filter((file) => !file.includes("-production")));
    expect(plain(hashed, 12)).toEqual(expect.arrayContaining(["assets/lazy.js", "assets/logo.png", "assets/worker-chunk.js", "assets/worker.bin"]));
  }, 30_000);

  it("leaves out files a plugin names itself, even beside a hashed twin", async () => {
    const emit: Plugin = {
      name: "emit",
      generateBundle() {
        if (this.environment.config.isWorker) return;
        this.emitFile({ type: "asset", name: "notes.txt", fileName: "assets/notes-homepage.txt", source: "notes" });
        this.emitFile({ type: "asset", fileName: "assets/bare-homepage.txt", source: "bare" });
        this.emitFile({ type: "asset", name: "twin.txt", source: "twin" });
        this.emitFile({ type: "asset", name: "twin.txt", fileName: "assets/twin-homepage.txt", source: "twin" });
        this.emitFile({ type: "asset", name: "late.txt", source: "late" });
      },
    };
    const { written, hashed } = await build(undefined, undefined, { plugins: [emit] });
    expect(written).toEqual(expect.arrayContaining(["assets/bare-homepage.txt", "assets/notes-homepage.txt", "assets/twin-homepage.txt"]));
    // late.txt has a hash, but nothing tells it from a file renamed since.
    expect(written).toContainEqual(expect.stringMatching(/^assets\/late-[\w-]{8}\.txt$/));
    expect(hashed.filter((file) => file.endsWith(".txt"))).toEqual([]);
  }, 30_000);

  it.each(renames)("leaves out files a plugin renames to -$suffix, order $order", async ({ order, suffix }) => {
    const plugins = [renamer(order, suffix, false)];
    const names = ["logo.png", "lazy.js", "lazy.css"];
    for (const output of [undefined, custom]) {
      const { missing, hashed, expected } = renamed(await build(output, output, { plugins }), suffix, names);
      expect(missing).toEqual([]);
      expect(hashed).toEqual(expected);
    }
  }, 30_000);

  it.each(renames)("leaves out files a plugin emits again as -$suffix, order $order", async ({ order, suffix }) => {
    const { missing, hashed, expected } = renamed(await build(undefined, undefined, { plugins: [renamer(order, suffix, false, true)] }), suffix, ["logo.png", "lazy.css"]);
    expect(missing).toEqual([]);
    expect(hashed).toEqual(expected);
  }, 30_000);

  it.each(renames)("leaves out files a worker plugin renames to -$suffix, order $order", async ({ order, suffix }) => {
    const worker = { plugins: () => [renamer(order, suffix, true)] };
    const { missing, hashed, expected } = renamed(await build(undefined, undefined, { worker }), suffix, ["worker-chunk.js", "worker.bin"]);
    expect(missing).toEqual([]);
    expect(hashed).toEqual(expected);
  }, 30_000);

  it.each([null, "post"] as const)("leaves out the one stylesheet of cssCodeSplit: false once renamed, order %s", async (order) => {
    // Listed after Vite's own plugins, so it runs after Vite emits the stylesheet.
    const plugins: Plugin[] = [{ ...renamer(order, "homepage", false), enforce: "post" }];
    const { missing, hashed, expected } = renamed(await build(undefined, undefined, { plugins, build: { cssCodeSplit: false } }), "homepage", ["style.css"]);
    expect(missing).toEqual([]);
    expect(hashed).toEqual(expected);
  }, 30_000);

  it("follows a watched build from one rebuild to the next", async () => {
    const root = mkdtempSync(join(tmpdir(), "gosolid-hashed-"));
    roots.push(root);
    for (const [file, content] of Object.entries(files)) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), content);
    }
    let rename = false;
    const plugin: Plugin = {
      name: "sometimes",
      generateBundle: {
        order: "pre",
        handler(_output, bundle) {
          if (!rename) return;
          for (const output of Object.values(bundle)) if (output.fileName.startsWith("assets/logo-")) output.fileName = "assets/logo-homepage.png";
        },
      },
    };
    const builder = await createBuilder({
      root,
      configFile: false,
      logLevel: "silent",
      plugins: [gosolid({ ssrEntry: "src/entry-server.ts", clientEntry: "src/entry-client.ts" }), plugin],
      worker: { format: "es" },
      build: { assetsInlineLimit: 0, watch: {} },
    });
    const client = builder.environments.client;
    if (client === undefined) throw new Error("no client environment");
    const watcher = await builder.build(client);
    if (!("on" in watcher)) throw new Error("not watching");
    const dist = join(root, "dist/client");
    const rebuilt = async (): Promise<void> =>
      new Promise((done, fail) => {
        watcher.on("event", (event) => {
          if (event.code === "END") done();
          if (event.code === "ERROR") fail(event.error);
        });
      });
    const check = (): readonly string[] => {
      const written = readdirSync(join(dist, "assets")).map((file) => `assets/${file}`);
      written.sort();
      const hashed = readList(join(dist, HASHED_ASSETS_FILE));
      expect(hashed).toEqual(generated(written).filter((file) => file !== "assets/logo-homepage.png"));
      return plain(hashed);
    };
    const edit = async (file: string, content: string): Promise<void> => {
      const next = rebuilt();
      writeFileSync(join(root, file), content);
      await next;
    };
    try {
      await rebuilt();
      expect(check()).toContain("assets/logo.png");
      rename = true;
      // The worker's files come from Vite's cache.
      await edit("src/lazy.ts", `console.log("changed");\n`);
      expect(check()).toEqual(expect.arrayContaining(workerFiles));
      expect(check()).not.toContain("assets/logo.png");
      rename = false;
      await edit("src/nested.ts", "postMessage(2);\n");
      expect(check()).toEqual(expect.arrayContaining(["assets/logo.png", ...workerFiles]));
    } finally {
      await watcher.close();
    }
  }, 30_000);

  it("leaves out assets whose [hash] another plugin takes out of assetFileNames", async () => {
    const unhash: Plugin = {
      name: "unhash",
      applyToEnvironment: ({ name }) => name === "client",
      outputOptions: {
        order: "post",
        handler(options) {
          const names = options.assetFileNames;
          return { ...options, assetFileNames: (asset) => String(typeof names === "function" ? names(asset) : names).replace("[hash]", "homepage") };
        },
      },
    };
    const { written, hashed } = await build(undefined, undefined, { build: { rolldownOptions: { plugins: [unhash] } } });
    expect(written).toContain("assets/logo-homepage.png");
    expect(hashed).toEqual(generated(written).filter((file) => !file.includes("-homepage.")));
  }, 30_000);

  it("keeps the app's own worker plugins", async () => {
    let ran = false;
    const own: Plugin = { name: "own", buildStart: () => void (ran = true) };
    const { written, hashed } = await build(undefined, undefined, { worker: { plugins: () => [own] } });
    expect(ran).toBe(true);
    expect(hashed).toEqual(generated(written));
  }, 30_000);
});
