import "server-only";

import { ApiError } from "@harly/api";

import { actorHasPermission, type WorkspaceSearchActor } from "@/features/search/scope";

/** Every activity function takes the actor and asks this first (design 5.3). */
export function assertAutomationsManage(actor: WorkspaceSearchActor): void {
  if (!actorHasPermission(actor, "automations:manage")) {
    throw ApiError.forbidden("Automations permission required.");
  }
}
