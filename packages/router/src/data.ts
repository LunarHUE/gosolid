// The `@lunarhue/solidgo/data` entry: the `/_data` stream reader and the
// client that loads it into reactive reads. It imports solid-js at runtime,
// so it lives outside the root entry, which only names Solid types.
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
export {
  DataStreamError,
  parseFrame,
  readNDJSON,
  type AbortSignalLike,
  type AbortSignalParts,
  type ByteStream,
  type ByteStreamReader,
} from "./ndjson.js";
