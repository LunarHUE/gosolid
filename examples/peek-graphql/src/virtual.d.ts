// The route table @lunarhue/gosolid-vite generates, which the client entry imports.
declare module "virtual:gosolid/routes" {
  import type { ClientRoute } from "@lunarhue/gosolid/router";

  export const routes: readonly ClientRoute[];
}
