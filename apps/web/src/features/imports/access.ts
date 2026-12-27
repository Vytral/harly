import "server-only";

import { actorCanAccess, actorHoldsPermission, resolveActorAccess, type ActorAccess } from "@/features/workspaces/actor-access";

import { ImportError } from "./errors";

export type ImportActor = { workspaceId: string; userId: string };

/** The member's access, when they may put people into this job right now. */
export async function importAccess(actor: ImportActor, jobId: string): Promise<ActorAccess | null> {
  const access = await resolveActorAccess(actor.workspaceId, actor.userId);
  if (!access || !actorHoldsPermission(access, "candidates:edit")) return null;
  return (await actorCanAccess(access, "job", jobId)) ? access : null;
}

export async function requireImportAccess(actor: ImportActor, jobId: string): Promise<ActorAccess> {
  const access = await importAccess(actor, jobId);
  if (!access) throw new ImportError("forbidden");
  return access;
}
