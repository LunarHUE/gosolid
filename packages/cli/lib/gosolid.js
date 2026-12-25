// @ts-check
// The package's public API.
export {
  BINARY_PATH_ENV,
  PLATFORM_PACKAGES,
  binaryName,
  main,
  missingBinaryMessage,
  platformPackage,
  resolveBinary,
} from "./internal.js";

/** @typedef {import("./internal.js").Host} Host */
/** @typedef {import("./internal.js").Resolution} Resolution */
/** @typedef {import("./internal.js").SpawnResult} SpawnResult */
/** @typedef {import("./internal.js").Runtime} Runtime */
