// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { hydrateApp } from "./client.js";

afterEach(() => {
  document.body.replaceChildren();
});

describe("hydrateApp", () => {
  it("fails without the element the server rendered into", async () => {
    await expect(hydrateApp({ routes: [] })).rejects.toThrow("no #app to hydrate");
  });
});
