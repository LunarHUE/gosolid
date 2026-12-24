// What `status()` and `error()` say in the server's HTML when loaders answer
// late, rendered through createServerEntry into the pages settled.test.ts hydrates.
import { describe, expect, it } from "vitest";
import { routes } from "./fixtures/settled-app.js";
import { createServerEntry, type ServerHost } from "./server.js";

type Outcome = "ok" | "loader_failed" | "not_found";

/** Ends this turn of the event loop, and with it the chunk Solid is collecting. */
const nextTurn = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * Renders `path`. Each group in `late` answers together, once the shell or the
 * group before it is written. The other keys answer together, before the shell.
 * Solid sends what lands in one turn as one chunk, so separate timers would
 * leave the page's chunks to how busy the machine is.
 */
async function render(path: string, ...late: readonly Readonly<Record<string, Outcome>>[]): Promise<{ readonly html: string; readonly shell: string }> {
  const chunks: string[] = [];
  const outcomes: Readonly<Record<string, Outcome>> = Object.assign({}, ...late);
  const waiting: (() => void)[] = [];
  const groups = late.map((group) => ({ keys: Object.keys(group), promise: new Promise<void>((resolve) => waiting.push(resolve)) }));
  let shell = "";
  let onTime: Promise<void> | undefined;
  await new Promise<void>((resolve, reject) => {
    const host: ServerHost = {
      __hostWrite: (chunk) => {
        chunks.push(chunk);
        if (shell === "") {
          if (!chunk.includes("<html")) return;
          shell = chunks.join("");
        }
        const answer = waiting.shift();
        if (answer !== undefined) void nextTurn().then(answer);
      },
      __hostDone: (error) => (error === undefined ? resolve() : reject(error)),
      __goFetch: async (_view, key) => {
        await (groups.find((group) => group.keys.includes(key))?.promise ?? (onTime ??= nextTurn()));
        const code = outcomes[key] ?? "ok";
        if (code !== "ok") throw Object.assign(new Error("db password is hunter2"), { code });
        return { hostname: `${key}!` };
      },
    };
    createServerEntry({ routes, assets: { entry: "/_client/entry.js", scripts: [], css: [], modulepreload: [], routes: {} }, host })({
      url: path,
      buildId: "b1",
      views: [{ name: "page", path }],
    });
  });
  return { html: chunks.join(""), shell };
}

describe("a cold load whose loaders answer late", () => {
  it("renders status() as success once the value is in, inside <Loading> and outside it", async () => {
    const { html, shell } = await render("/", { slow: "ok", extra: "ok", adapted: "ok" });
    expect(shell).toMatch(/class="bare-status"[^>]*>success</);
    expect(shell).toMatch(/class="bare-data"[^>]*>bare!</);
    expect(shell).toContain('class="bare-ready"');
    expect(shell).not.toContain("spinner");
    expect(shell).toContain('class="slow-loading"');
    expect(html).toMatch(/class="slow-status"[^>]*>success</);
    expect(html).toMatch(/class="extra-data"[^>]*>extra! success</);
    expect(html).toMatch(/class="adapted"[^>]*>adapted! success no error</);
    await expect(html).toMatchFileSnapshot("./fixtures/settled-ok.html");
  });

  it("renders an optional key's late failure on its read", async () => {
    const { html, shell } = await render("/", { extra: "loader_failed", adapted: "not_found" });
    expect(shell).toContain('class="extra-loading"');
    expect(html).toMatch(/class="extra-error"[^>]*>gosolid\[GS601\]: loader_failed error</);
    expect(html).toMatch(/class="adapted"[^>]*>none error gosolid\[GS601\]: not_found</);
    expect(html).not.toContain('class="extra-data"');
    expect(html).toMatch(/errors:\$R\[\d+\]=\{extra:"loader_failed",adapted:"not_found"\}/);
    expect(html).not.toContain("hunter2");
    await expect(html).toMatchFileSnapshot("./fixtures/settled-optional.html");
  });

  it("leaves a boundary that failed for another reason to Solid", async () => {
    const { html, shell } = await render("/browser", { slow: "ok" });
    expect(shell).toContain('class="browser-loading"');
    expect(html).not.toContain('class="browser-data"');
    await expect(html).toMatchFileSnapshot("./fixtures/settled-browser.html");
  });

  it.each([
    ["loader_failed", "settled-required.html"],
    ["not_found", "settled-missing.html"],
  ] as const)("keeps the <Loading> fallback when a required key fails with %s", async (code, file) => {
    const { html, shell } = await render("/whole", { extra: "ok" }, { slow: code });
    expect(shell).toContain('class="whole-loading"');
    expect(html).not.toContain('class="whole-empty"');
    expect(html).not.toContain('class="page-error"');
    // Nothing takes the fallback's place.
    expect(html).toMatch(/<template id="pl-\w+">.*whole-loading.*<!--pl-\w+-->/);
    expect(html).not.toMatch(/\("pl-\w+"\)/);
    expect(html.match(/id="gosolid-kept-fallbacks"/g)).toHaveLength(1);
    expect(html).not.toMatch(/<template id="\w+"[^>]* e>/);
    expect(html).toContain(`slow:"${code}"`);
    expect(html).not.toContain("hunter2");
    await expect(html).toMatchFileSnapshot(`./fixtures/${file}`);
  });

  it("says the fallbacks are kept ahead of a chunk that holds the failure and an earlier value", async () => {
    const { html, shell } = await render("/whole", { extra: "ok", slow: "not_found" });
    expect(shell).toContain('class="whole-loading"');
    expect(shell).not.toContain("gosolid-kept-fallbacks");
    expect(html.slice(shell.length)).toMatch(/^<template id="gosolid-kept-fallbacks"><\/template><script>/);
    expect(html.match(/id="gosolid-kept-fallbacks"/g)).toHaveLength(1);
    expect(html).not.toMatch(/\("pl-\w+"\)/);
    expect(html).not.toMatch(/<template id="\w+"[^>]* e>/);
    await expect(html).toMatchFileSnapshot("./fixtures/settled-merged.html");
  });
});
