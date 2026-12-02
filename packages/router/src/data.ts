// The `@lunarhue/gosolid/data` entry: the client that loads the `/_data`
// stream into reactive reads. It imports solid-js at runtime, so it lives
// outside the root entry, which only names Solid types.
export {
  createDataClient,
  DataLoadError,
  withChunkSkewFallback,
  type DataClient,
  type DataClientOptions,
  type DataFetchInit,
  type DataLoadErrorCode,
  type DataLoadResult,
  type DataResponse,
  type VersionSkewHandler,
} from "./data-client.js";
export { DataStreamError } from "./ndjson.js";
