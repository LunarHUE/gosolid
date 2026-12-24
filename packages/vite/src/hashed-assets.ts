// Tells Go which files of the browser build have their hash in their name, so
// that it can cache those forever. A name alone doesn't say: `[name]-[hash]`
// and `[name]-homepage` look the same. So this asks the bundler how it named
// each file and leaves out any it can't be sure of.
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

/** An asset the bundler named from `assetFileNames`. */
interface NamedAsset {
  readonly source: string | Uint8Array;
  hashed: boolean;
}

// What Rolldown puts in `preliminaryFileName` where the hash will go.
const hashPlaceholder = /!~\{[^}]+\}~/;
const hashPattern = /\[hash(?::\d+)?\]/;

const sameSource = (a: string | Uint8Array, b: string | Uint8Array): boolean =>
  typeof a === "string" || typeof b === "string" ? a === b : Buffer.compare(a, b) === 0;

/** The files in `bundle` the bundler put a hash in the name of. `named` has the assets it named itself. */
function hashedFiles(bundle: Rolldown.OutputBundle, named: ReadonlyMap<string, readonly NamedAsset[]>): string[] {
  const files: string[] = [];
  const claims = new Map<NamedAsset, string[]>();
  for (const output of Object.values(bundle)) {
    if (output.type === "chunk") {
      if (hashPlaceholder.test(output.preliminaryFileName)) files.push(output.fileName);
      continue;
    }
    const found = output.names.map((name) => named.get(name)?.find(({ source }) => sameSource(source, output.source)));
    if (found.length === 0 || !found.every((asset) => asset?.hashed === true)) continue;
    for (const asset of found) if (asset !== undefined) claims.set(asset, [...(claims.get(asset) ?? []), output.fileName]);
  }
  // A plugin can emit the same name and content once more under a fileName of
  // its own. Which of the two has the hash is then unknown.
  const unsure = new Set([...claims.values()].filter((names) => names.length > 1).flat());
  return [...files, ...new Set([...claims.values()].flat())].filter((file) => !unsure.has(file));
}

/**
 * A plugin that writes `HASHED_ASSETS_FILE`. It belongs in the client build
 * and, as the same object, in `worker.plugins`: Vite bundles each worker by
 * itself, then copies its files into the client build without saying how they
 * were named.
 */
export function hashedAssets(): Plugin {
  const builds = new WeakMap<Environment, Map<string, NamedAsset[]>>();
  const namedIn = (environment: Environment): Map<string, NamedAsset[]> => {
    const named = builds.get(environment) ?? new Map<string, NamedAsset[]>();
    builds.set(environment, named);
    return named;
  };
  // Every hashed file so far. Vite reuses a worker's files when it builds again.
  const hashed = new Set<string>();
  const find = (environment: Environment, bundle: Rolldown.OutputBundle): void => {
    for (const file of hashedFiles(bundle, namedIn(environment))) hashed.add(file);
  };

  return {
    name: "lunarhue:gosolid-hashed-assets",
    // Runs assetFileNames as it is, and notes whether it asked for a hash. The
    // bundler doesn't call it for an asset with a fileName of its own.
    outputOptions: {
      order: "post",
      handler(options) {
        const names = options.assetFileNames;
        if (names === undefined) return null;
        const named = namedIn(this.environment);
        return {
          ...options,
          assetFileNames(asset) {
            const pattern = typeof names === "function" ? names(asset) : names;
            const hasHash = hashPattern.test(pattern);
            for (const name of asset.names) {
              const known = named.get(name) ?? [];
              named.set(name, known);
              const same = known.find(({ source }) => sameSource(source, asset.source));
              if (same === undefined) known.push({ source: asset.source, hashed: hasHash });
              else same.hashed &&= hasHash;
            }
            return pattern;
          },
        };
      },
    },
    // Before Vite edits the stylesheets, which then no longer match what it named.
    generateBundle: {
      order: "pre",
      handler(_output, bundle) {
        find(this.environment, bundle);
      },
    },
    // Again for the files other generateBundle hooks added. Workers don't get here.
    writeBundle: {
      order: "post",
      handler(output, bundle) {
        const { config } = this.environment;
        find(this.environment, bundle);
        const files = Object.keys(bundle).filter((file) => hashed.has(file));
        files.sort();
        const list: HashedAssets = { version: 1, hashed: files };
        const file = resolve(config.root, output.dir ?? config.build.outDir, HASHED_ASSETS_FILE);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, `${JSON.stringify(list, undefined, 2)}\n`);
      },
    },
  };
}
