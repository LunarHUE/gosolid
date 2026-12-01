// size-limit checks for the published entries. Peers (solid-js, @solidjs/web)
// stay external, so each size is our own code.
//
// The browser checks read @solidjs/web's `isServer` as `false`, the way an
// app's client build does, so server-only branches drop out of the count.

/** Rewrites `import { isServer } from "@solidjs/web"` in dist/ to a local `false`. */
const foldIsServer = {
  name: "solidgo:fold-is-server",
  transform(code) {
    return code.replace(/import \{([^}]*)\} from "@solidjs\/web";/, (statement, specifiers) => {
      const names = specifiers.split(",").map((name) => name.trim());
      if (!names.includes("isServer")) return statement;
      const rest = names.filter((name) => name !== "isServer");
      return `${rest.length > 0 ? `import { ${rest.join(", ")} } from "@solidjs/web";` : ""}const isServer = false;`;
    });
  },
};

const browser = (config) => ({ ...config, plugins: [config.plugins ?? [], foldIsServer].flat() });

export default [
  { name: ".", path: "dist/index.js", import: "*", limit: "1.15 kB" },
  { name: "./data", path: "dist/data.js", import: "*", limit: "1.95 kB" },
  { name: "./router (browser)", path: "dist/router.js", import: "*", limit: "10.3 kB", modifyRolldownConfig: browser },
  { name: "./server", path: "dist/server.js", import: "*", limit: "9.05 kB" },
  { name: "./client (browser)", path: "dist/client.js", import: "*", limit: "8.9 kB", modifyRolldownConfig: browser },
  {
    // What a typical app ships to the browser: the client entry, the router
    // parts its pages use, and the root helpers.
    name: "browser app",
    path: ["dist/client.js", "dist/router.js", "dist/index.js"],
    import: {
      "dist/client.js": "{ hydrateApp }",
      "dist/router.js": "{ Link, useNavigate, useSearchParam, useLocation, useParams, useRevalidator }",
      "dist/index.js": "{ clientOnly, defineClientCapability }",
    },
    limit: "10.1 kB",
    modifyRolldownConfig: browser,
  },
];
