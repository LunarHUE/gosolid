import { packageTests } from "../../vitest.base.ts";

// Unit and type tests. Server rendering tests compile JSX, so they run in
// vitest.ssr.config.ts. The data client tests write signals, which needs
// Solid's browser build.
export default packageTests({ conditions: ["browser"] });
