// The GraphQL documents the routes run, with their result types. Every
// object asks for __typename and id, so the adapter can normalize it.
import { graphql } from "./graphql.ts";

export interface Machine {
  readonly __typename: "Machine";
  readonly id: string;
  readonly hostname: string;
  readonly online: boolean;
  readonly cpu: number;
}

export interface Alert {
  readonly __typename: "Alert";
  readonly id: string;
  readonly severity: "critical" | "warning" | "info";
  readonly message: string;
}

export const FleetQuery = graphql<{
  readonly machines: readonly Machine[];
  readonly alerts: readonly (Alert & { readonly machine: Pick<Machine, "__typename" | "id" | "hostname"> })[];
}>(`query Fleet {
  machines { __typename id hostname online cpu }
  alerts { __typename id severity message machine { __typename id hostname } }
}`);

export const MachineQuery = graphql<
  {
    readonly machine: (Machine & { readonly alerts: readonly Alert[] }) | null;
  },
  { readonly id: string }
>(`query Machine($id: ID!) {
  machine(id: $id) {
    __typename id hostname online cpu
    alerts { __typename id severity message }
  }
}`);

export const AlertQuery = graphql<
  {
    readonly alert: (Alert & { readonly machine: Machine }) | null;
  },
  { readonly id: string }
>(`query Alert($id: ID!) {
  alert(id: $id) {
    __typename id severity message
    machine { __typename id hostname online cpu }
  }
}`);
