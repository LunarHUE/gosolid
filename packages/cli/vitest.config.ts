import { defineProject } from "vitest/config";

// The package ships plain JavaScript with no build, so its tests sit in test/.
export default defineProject({
  test: {
    name: "@lunarhue/gosolid-cli",
    include: ["test/**/*.test.ts"],
  },
});
