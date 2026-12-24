// Tells Go which files of the browser build have their hash in their name, so
// that it can cache those forever. A name alone doesn't say: `[name]-[hash]`
// and `[name]-homepage` look the same. So this asks the bundler how it named
// each file and leaves out any it can't be sure of.
import { hash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { Environment, Plugin, Rolldown } from "vite";

/** The list's path in the client build. Go never serves a dot folder. */
export const HASHED_ASSETS_FILE = ".vite/gosolid-assets.json";

/** The list Go reads. `contract/hashed-assets.json` is an example. */
export interface HashedAssets {
  readonly version: 1;
  /** Paths relative to the client build, sorted. */
  readonly hashed: readonly string[];
}

// What Rolldown puts in `preliminaryFileName` where the hash will go.
const hashPlaceholder = /!~\{[^}]+\}~/;
const hashPattern = /\[hash(?::\d+)?\]/;

const assetKey = (name: string, source: string | Uint8Array): string => hash("sha256", source) + name;

/**
 * The files in `bundle` the bundler put a hash in the name of. `named` says,
 * for each asset it named itself, whether that name has one. Only right while
 * no plugin has renamed anything in `bundle`.
 */
function hashedFiles(bundle: Rolldown.OutputBundle, named: ReadonlyMap<string, boolean>): Set<string> {
  const files = new Set<string>();
  const claims = new Map<string, string>();
  for (const output of Object.values(bundle)) {
    const { fileName } = output;
    if (output.type === "chunk") {
      if (hashPlaceholder.test(output.preliminaryFileName)) files.add(fileName);
      continue;
    }
    const keys = output.names.map((name) => assetKey(name, output.source));
    if (keys.length === 0 || !keys.every((key) => named.get(key))) continue;
    files.add(fileName);
    for (const key of keys) {
      // A plugin can emit the same name and content once more under a fileName
      // of its own. Which of the two has the hash is then unknown.
      const other = claims.get(key) ?? fileName;
      if (other !== fileName) for (const file of [other, fileName]) files.delete(file);
      claims.set(key, fileName);
    }
  }
  return files;
}

const PLUGIN_NAME = "lunarhue:gosolid-hashed-assets";

const isCssPost = (plugin: unknown): boolean => typeof plugin === "object" && plugin !== null && "name" in plugin && plugin.name === "vite:css-post";

/**
 * Puts plugins around `plugins` that add to `hashed` each file the bundler
 * names by its hash. They look before any other plugin can rename a file: a
 * renamed one still says it was named with a hash.
 */
function watchNames(plugins: Rolldown.RolldownPluginOption, hashed: Set<string>): Rolldown.RolldownPluginOption[] {
  const named = new Map<string, boolean>();
  let before: Rolldown.OutputBundle = {};
  const add = (bundle: Rolldown.OutputBundle): void => {
    for (const file of hashedFiles(bundle, named)) if (!(file in before)) hashed.add(file);
  };
  const first: Rolldown.Plugin = {
    name: PLUGIN_NAME,
    buildStart: {
      order: "pre",
      handler() {
        named.clear();
      },
    },
    generateBundle: {
      order: "pre",
      handler(_output, bundle) {
        before = {};
        add(bundle);
      },
    },
  };
  // With cssCodeSplit: false Vite emits the one stylesheet only now. Whatever
  // else plugins emit this late could have been renamed since, so it isn't listed.
  const beforeCss: Rolldown.Plugin = {
    name: PLUGIN_NAME,
    generateBundle(_output, bundle) {
      before = { ...bundle };
    },
  };
  const afterCss: Rolldown.Plugin = {
    name: PLUGIN_NAME,
    generateBundle(_output, bundle) {
      add(bundle);
    },
  };
  // Runs assetFileNames as the other plugins left it, and notes whether it
  // asked for a hash. The bundler doesn't call it for an asset with a fileName
  // of its own.
  const last: Rolldown.Plugin = {
    name: PLUGIN_NAME,
    outputOptions: {
      order: "post",
      handler(options) {
        const names = options.assetFileNames;
        if (names === undefined) return null;
        return {
          ...options,
          assetFileNames(asset) {
            const pattern = typeof names === "function" ? names(asset) : names;
            for (const name of asset.names) {
              const key = assetKey(name, asset.source);
              named.set(key, named.get(key) !== false && hashPattern.test(pattern));
            }
            return pattern;
          },
        };
      },
    },
  };
  const list = Array.isArray(plugins) ? plugins : [plugins];
  return [first, ...list.flatMap((plugin) => (isCssPost(plugin) ? [beforeCss, plugin, afterCss] : [plugin])), last];
}

/**
 * A plugin that writes `HASHED_ASSETS_FILE`. It belongs in the client build
 * and, as the same object, in `worker.plugins`: Vite bundles each worker by
 * itself, then copies its files into the client build without saying how they
 * were named.
 */
export function hashedAssets(): Plugin {
  // Kept for good, since Vite reuses a worker's files when it builds again.
  const inWorkers = new Set<string>();
  const inPage = new WeakMap<Environment, Set<string>>();
  return {
    name: PLUGIN_NAME,
    options: {
      order: "post",
      handler(options) {
        const hashed = this.environment.config.isWorker ? inWorkers : new Set<string>();
        inPage.set(this.environment, hashed);
        return { ...options, plugins: watchNames(options.plugins, hashed) };
      },
    },
    // Workers don't get here.
    writeBundle: {
      order: "post",
      handler(output, bundle) {
        const { config } = this.environment;
        const hashed = Object.values(bundle)
          .map(({ fileName }) => fileName)
          .filter((file) => inPage.get(this.environment)?.has(file) === true || inWorkers.has(file));
        hashed.sort();
        const list: HashedAssets = { version: 1, hashed };
        const file = resolve(config.root, output.dir ?? config.build.outDir, HASHED_ASSETS_FILE);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, `${JSON.stringify(list, undefined, 2)}\n`);
      },
    },
  };
}
