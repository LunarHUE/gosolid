// Pieces the router, the server entry and the client entry share. Not part
// of any published entry.
import type { DataDescriptor, JsonValue, ParamRef } from "./index.js";

/** The `<meta name>` the server writes its build ID into, for the client's `/_data` skew check. */
export const BUILD_ID_META = "solidgo-build-id";

function isParamRef(value: JsonValue | ParamRef): value is ParamRef {
  return typeof value === "object" && value !== null && "$param" in value;
}

/** A capability's input with each `param()` replaced by the matched param. */
export function resolveInput(descriptor: DataDescriptor, params: { readonly [name: string]: string }): JsonValue {
  const input: Record<string, JsonValue> = {};
  for (const [key, value] of Object.entries(descriptor.input)) {
    input[key] = isParamRef(value) ? (params[value.$param] ?? "") : value;
  }
  return input;
}
