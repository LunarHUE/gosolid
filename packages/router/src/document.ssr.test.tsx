// Renders the apps in fixtures/document-app.ts through createServerEntry into
// the pages document.test.ts hydrates: the default document, a root layout's
// own Document, and a root layout that renders <html> under
// unsafeHydrateDocument.
import type { JSX } from "@solidjs/web";
import { describe, expect, it } from "vitest";
import { documentRoutes, routes } from "./fixtures/document-app.js";
import type { ClientRoute } from "./router.js";
import { createServerEntry, Head, type ClientAssets, type DocumentProps, type ServerEntryOptions } from "./server.js";

const assets: ClientAssets = { entry: "/_client/entry.js", scripts: [], css: [], modulepreload: [], routes: {} };

function Document(props: DocumentProps): JSX.Element {
  return (
    <html lang="fr">
      <head>
        <Head />
        <meta name="theme-color" content="#000" />
      </head>
      <body class="custom">{props.children}</body>
    </html>
  );
}

function render(table: readonly ClientRoute[], options: Partial<ServerEntryOptions> = {}): Promise<string> {
  let out = "";
  return new Promise((resolve, reject) => {
    createServerEntry({
      routes: table,
      assets,
      ...options,
      host: {
        __hostWrite: (chunk) => {
          out += chunk;
        },
        __hostDone: (error) => (error === undefined ? resolve(out) : reject(error)),
        __goFetch: () => Promise.reject(new Error("no data")),
      },
    })({ url: "/", buildId: "b1", views: [{ name: "page", path: "/" }], routes: [{ id: "/", params: {} }] });
  });
}

describe("document fixtures", () => {
  it("writes the default document", async () => {
    const html = await render(routes);
    expect(html).toMatch(/<body><div id="app">/);
    await expect(html).toMatchFileSnapshot("./fixtures/document-default.html");
  });

  it("writes the root layout's own Document", async () => {
    const html = await render(routes, { layout: { Document } });
    expect(html).toMatch(/<body class="custom"><div id="app">/);
    await expect(html).toMatchFileSnapshot("./fixtures/document-custom.html");
  });

  it("writes a whole document the browser hydrates", async () => {
    const html = await render(documentRoutes, { layout: { Document }, unsafeHydrateDocument: true });
    expect(html).not.toContain('id="app"');
    await expect(html).toMatchFileSnapshot("./fixtures/document-unsafe.html");
  });
});
