/** The browser entry's URL: Vite's source module in dev, the built file Go serves in production. */
export const CLIENT_ENTRY = import.meta.env.DEV ? "/src/entry-client.tsx" : "/_client/client.js";

/** The meta tag the server writes its build ID into, for the client's /_data skew check. */
export const BUILD_ID_META = "solidgo-build-id";
