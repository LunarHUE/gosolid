// Production builds with `intl.defaultTimeZone`, which has to have time zone data.
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createBuilder } from "vite";
import { afterEach, describe, expect, it } from "vitest";
import { gosolid, type GoSolidIntlOptions } from "./index.js";

const packageDir = fileURLToPath(new URL("..", import.meta.url));
const intlSource = fileURLToPath(new URL("../../intl/src/", import.meta.url));
const entryPoints = ["resolve", "core", "list-format", "relative-time-format", "display-names"];

describe("defaultTimeZone", { timeout: 60_000 }, () => {
  let root = "";
  afterEach(() => {
    if (root !== "") rmSync(root, { recursive: true, force: true });
    root = "";
  });

  const build = async (intl: Omit<GoSolidIntlOptions, "locales">): Promise<void> => {
    root = mkdtempSync(join(packageDir, ".build-intl-"));
    const files: Record<string, string> = {
      "src/entry-client.ts": "export {};\n",
      "src/entry-server.ts": `import "virtual:gosolid/intl";\n`,
      // The plugin finds gosolid-intl from the app. This one is its source, so the test needs no build.
      "intl/package.json": JSON.stringify({
        name: "@lunarhue/gosolid-intl",
        type: "module",
        exports: Object.fromEntries(entryPoints.map((name) => [`./${name}`, `./${name}.ts`])),
      }),
      ...Object.fromEntries(entryPoints.map((name) => [`intl/${name}.ts`, `export * from ${JSON.stringify(`${intlSource}${name}.ts`)};\n`])),
    };
    for (const [file, content] of Object.entries(files)) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), content);
    }
    mkdirSync(join(root, "node_modules/@lunarhue"), { recursive: true });
    symlinkSync(join(root, "intl"), join(root, "node_modules/@lunarhue/gosolid-intl"), "dir");
    const builder = await createBuilder({
      root,
      configFile: false,
      logLevel: "silent",
      plugins: [gosolid({ ssrEntry: "src/entry-server.ts", clientEntry: "src/entry-client.ts", intl: { locales: ["en"], ...intl } })],
    });
    await builder.buildApp();
  };

  it("fails the build for a zone \"golden\" leaves out", async () => {
    await expect(build({ defaultTimeZone: "Europe/Kyiv" })).rejects.toThrow(/"Europe\/Kyiv" has no data with timeZones: "golden"\. Set timeZones: "all"/);
  });

  it("fails the build for a name that isn't a time zone", async () => {
    await expect(build({ defaultTimeZone: "Not/AZone", timeZones: "all" })).rejects.toThrow(/"Not\/AZone" is not a valid IANA time zone/);
  });

  it("builds with a zone \"all\" has", async () => {
    await build({ defaultTimeZone: "Europe/Kyiv", timeZones: "all" });
    expect(existsSync(join(root, "dist/ssr.js"))).toBe(true);
  });
});
