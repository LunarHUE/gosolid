import { packageTests } from "../../vitest.base.ts";

// Unit and type tests. Server rendering tests compile JSX, so they run in
// vitest.ssr.config.ts.
export default packageTests();
