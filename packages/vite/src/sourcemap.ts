// Minimal Source Map v3 VLQ decoder for rewriting QuickJS `ssr.js:L:C` stack
// frames to original source files in dev mode (`POST /__gosolid/symbolicate`).
import { isAbsolute, relative, resolve } from "node:path";

/** Subset of a standard Source Map v3 object emitted by Rollup/Rolldown. */
export interface RawSourceMap {
  readonly sources: readonly (string | null)[];
  readonly names?: readonly string[];
  readonly mappings: string;
  readonly sourceRoot?: string;
}

interface Segment {
  readonly genCol: number;
  readonly sourceIdx: number;
  readonly origLine: number;
  readonly origCol: number;
}

const VLQ_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const VLQ_LOOKUP = new Int8Array(128).fill(-1);
for (let i = 0; i < VLQ_CHARS.length; i += 1) {
  VLQ_LOOKUP[VLQ_CHARS.charCodeAt(i)] = i;
}

function decodeMappings(mappings: string): Segment[][] {
  const lines: Segment[][] = [];
  let line: Segment[] = [];
  let genCol = 0;
  let sourceIdx = 0;
  let origLine = 0;
  let origCol = 0;

  let i = 0;
  const len = mappings.length;

  const readVlq = (): number => {
    let result = 0;
    let shift = 0;
    while (i < len) {
      const code = mappings.charCodeAt(i);
      i += 1;
      const digit = code < 128 ? (VLQ_LOOKUP[code] ?? -1) : -1;
      if (digit < 0) break;
      const cont = (digit & 32) !== 0;
      result += (digit & 31) << shift;
      shift += 5;
      if (!cont) break;
    }
    const neg = (result & 1) === 1;
    const val = result >> 1;
    return neg ? -val : val;
  };

  while (i < len) {
    const ch = mappings.charCodeAt(i);
    if (ch === 59) {
      // ';' starts a new generated line.
      lines.push(line);
      line = [];
      genCol = 0;
      i += 1;
      continue;
    }
    if (ch === 44) {
      // ',' separates segments on the same line.
      i += 1;
      continue;
    }
    genCol += readVlq();
    if (i < len && mappings.charCodeAt(i) !== 44 && mappings.charCodeAt(i) !== 59) {
      sourceIdx += readVlq();
      origLine += readVlq();
      origCol += readVlq();
      // Skip optional name index field.
      if (i < len && mappings.charCodeAt(i) !== 44 && mappings.charCodeAt(i) !== 59) {
        readVlq();
      }
      line.push({ genCol, sourceIdx, origLine, origCol });
    }
  }
  lines.push(line);
  return lines;
}

function formatSourcePath(source: string, root: string, mapDir: string, absolute: boolean, sourceRoot?: string): string {
  const joined = sourceRoot !== undefined && sourceRoot !== "" && !isAbsolute(source) ? `${sourceRoot.replace(/\/$/, "")}/${source}` : source;
  const clean = joined.split("?")[0] ?? joined;
  if (clean.startsWith("\0") || clean.startsWith("virtual:")) return clean;
  const abs = resolve(mapDir, clean);
  if (absolute) return abs;
  const rel = relative(root, abs).replaceAll("\\", "/");
  if (rel !== "" && !rel.startsWith("..") && !isAbsolute(rel)) return rel;
  return abs.replaceAll("\\", "/");
}

let decodedMap: RawSourceMap | undefined;
let decoded: Segment[][] = [];

const ssrFramePattern = /\bssr\.js:(\d+):(\d+)\b/g;

/**
 * Rewrites `ssr.js:<line>:<col>` locations in `stack` using `map`, returning
 * paths relative to `root` where possible so Vite's error overlay and Go's
 * `DiagnoseRenderError` can identify app files and `node_modules/<pkg>/`.
 * A file outside `root` gets its absolute path. `mapDir` is the folder the
 * map's relative sources start from, the one its bundle is written to.
 * With `absolute`, every file gets its absolute path.
 */
export function symbolicateStack(stack: string, map: RawSourceMap | undefined, root: string, mapDir: string = root, absolute = false): string {
  if (map === undefined || !stack.includes("ssr.js:")) return stack;
  // One failed render asks twice, for relative and for absolute paths.
  if (map !== decodedMap) {
    decoded = decodeMappings(map.mappings);
    decodedMap = map;
  }
  return stack.replaceAll(ssrFramePattern, (match, lineStr: string, colStr: string) => {
    const genLine = Number(lineStr) - 1;
    const genCol = Number(colStr) - 1;
    const segs = decoded[genLine];
    if (segs === undefined || segs.length === 0) return match;
    // Binary search for the last segment whose genCol <= requested genCol.
    let lo = 0;
    let hi = segs.length - 1;
    let best: Segment | undefined;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const seg = segs[mid];
      if (seg === undefined) break;
      if (seg.genCol <= genCol) {
        best = seg;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    if (best === undefined) best = segs[0];
    if (best === undefined) return match;
    const src = map.sources[best.sourceIdx];
    if (src === undefined || src === null) return match;
    const path = formatSourcePath(src, root, mapDir, absolute, map.sourceRoot);
    return `${path}:${best.origLine + 1}:${best.origCol + 1}`;
  });
}
