// Ambient declarations for GoSolid Vite virtual modules.
// Reference via `/// <reference types="@lunarhue/gosolid-vite/client" />`
// or add `"@lunarhue/gosolid-vite/client"` to `tsconfig.json`'s `compilerOptions.types`.

declare module "virtual:gosolid/routes" {
  import type { ClientRoute } from "@lunarhue/gosolid/router";
  export const routes: readonly ClientRoute[];
}

declare module "virtual:gosolid/assets" {
  import type { ClientAssets } from "@lunarhue/gosolid/server";
  const assets: ClientAssets;
  export default assets;
}

declare module "virtual:gosolid/entry-client.tsx" {}

declare module "virtual:gosolid/entry-server.tsx" {}

declare module "virtual:gosolid/dev-console" {}

declare module "virtual:gosolid/dev-styles" {}
