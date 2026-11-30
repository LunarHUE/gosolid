import { defineProject } from "vitest/config";

// Unit tests of the CI scripts' pure parts.
export default defineProject({
  test: {
    name: "@lunarhue/solidgo-scripts",
    include: ["*.test.ts"],
  },
});
