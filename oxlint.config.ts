import { defineConfig } from "oxlint";

export default defineConfig({
  // Setting `plugins` replaces the default set, so the defaults are listed too.
  plugins: ["eslint", "typescript", "unicorn", "oxc", "import", "vitest"],
  categories: {
    correctness: "error",
    suspicious: "warn",
  },
  options: {
    typeAware: true,
    denyWarnings: true,
  },
  rules: {
    // These check that imported names exist in the target module. oxlint's
    // resolver can't use the @lunarhue/source condition, so before a build it
    // reports false positives. tsc already checks the same thing with the condition.
    "import/namespace": "off",
    "import/default": "off",
    "import/no-named-as-default-member": "off",
  },
  ignorePatterns: ["**/dist/**", "**/coverage/**", "go/**", "e2e/playwright-report/**"],
});
