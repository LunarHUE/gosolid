// The route table @lunarhue/solidgo-vite generates, which the client entry imports.
declare module "virtual:solidgo/routes" {
  import type { ClientRoute } from "@lunarhue/solidgo/router";

  export const routes: readonly ClientRoute[];
}
