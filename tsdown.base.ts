import type { UserConfig } from "tsdown";

// Shared JS build for every package. Each package's tsdown.config.ts is
// `export default libraryBuild()`.
//
// Output is unbundled ESM in dist/. The packages ship no CommonJS build.
// Declarations come from `tsc -p tsconfig.build.json`, which writes them into
// the same folder after tsdown runs.
export function libraryBuild(): UserConfig {
  return {
    // Tests and their fixtures never ship.
    entry: ["src/**/*.ts", "!src/**/*.test.ts", "!src/**/*.test-d.ts", "!src/**/fixtures/**"],
    root: "src",
    format: "esm",
    outDir: "dist",
    unbundle: true,
    target: "es2022",
    platform: "neutral",
    // The typecheck tsconfig sets the @lunarhue/source condition; builds must not.
    tsconfig: "tsconfig.build.json",
    // tsdown turns dts on when package.json has `types`; tsc writes declarations.
    dts: false,
    hash: false,
    // Never inline anything from node_modules, devDependencies included.
    deps: { neverBundle: true },
    outExtensions: () => ({ js: ".js" }),
    failOnWarn: true,
  };
}
