import { lstatSync, mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";

/**
 * Links the `gosolid-vite` command into `dir`'s node_modules/.bin, the way
 * installing the published package does. In this repo `bun install` runs
 * before packages/vite has a dist/, and Bun links no command whose file is
 * missing. The link may dangle until packages/vite is built.
 */
export function linkGosolidVite(dir: string): void {
  const bin = join(dir, "node_modules", ".bin");
  const link = join(bin, "gosolid-vite");
  if (lstatSync(link, { throwIfNoEntry: false }) !== undefined) return;
  mkdirSync(bin, { recursive: true });
  symlinkSync("../@lunarhue/gosolid-vite/dist/cli.js", link);
}
