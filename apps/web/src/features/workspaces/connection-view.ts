import "server-only";

import type { ApiScope } from "@harly/api";

import { getMcpActor } from "@/lib/mcp/actor";
import type { McpScope } from "@/lib/mcp/types";

import type { ActorAccess } from "./actor-access";
import type { Permission } from "./permissions";

/**
 * What an API key or an assistant connection may be shown. The member's role
 * says what they may see; the key's or connection's scopes can only take away
 * from that. Code that shows private criteria or offer terms asks here, never
 * the permission alone.
 */

/** True outside an assistant request, where no connection narrows anything. */
export function connectionHas(scope: McpScope): boolean {
  const connection = getMcpActor();
  return !connection || connection.scopes.includes(scope);
}

export const seesPrivateCriteria = (permissions: readonly string[]) =>
  permissions.includes("jobs:view") && connectionHas("jobs:read");

export const seesOfferTerms = (permissions: readonly string[]) =>
  permissions.includes("offers:manage") && connectionHas("offers:read");

/** The scope a key needs for what each permission lets a read show. */
const SHOWN_WITH: Partial<Record<Permission, ApiScope>> = {
  "jobs:view": "jobs:read",
  "offers:manage": "offers:read",
};

/** The key's creator, for a read whose answer may hold private criteria or offer terms. */
export function actorForKeyRead(access: ActorAccess, scopes: readonly ApiScope[]): ActorAccess {
  return {
    ...access,
    permissions: access.permissions.filter((permission) => {
      const scope = SHOWN_WITH[permission];
      return !scope || scopes.includes(scope);
    }),
  };
}
