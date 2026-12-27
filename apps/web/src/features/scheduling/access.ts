import "server-only";

import { and, eq, inArray } from "drizzle-orm";

import { db, member } from "@harly/db";

import { actorHasPermission } from "@/features/search/scope";
import { resolveActorAccess, type ActorAccess } from "@/features/workspaces/actor-access";

import type { SchedulingErrorCode } from "./invitation-shared";
import { everyoneOn } from "./listing";
import { bookingRulesSchema, type BookingRules } from "./rules";

export type SchedulingContext = { workspaceId: string; actorUserId: string };

export class SchedulingError extends Error {
  constructor(readonly code: SchedulingErrorCode) {
    super(code);
    this.name = "SchedulingError";
  }
}

/** `interviews:manage`, with the member's job scope for what follows. */
export async function authorizeScheduling(ctx: SchedulingContext): Promise<ActorAccess> {
  const actor = await resolveActorAccess(ctx.workspaceId, ctx.actorUserId);
  if (!actor || !actorHasPermission(actor, "interviews:manage")) throw new SchedulingError("forbidden");
  return actor;
}

/** Valid rules naming only active members of this workspace. */
export async function checkedRules(workspaceId: string, rules: unknown): Promise<BookingRules> {
  const parsed = bookingRulesSchema.safeParse(rules);
  if (!parsed.success) throw new SchedulingError("invalid");
  const people = everyoneOn(parsed.data);
  const members = await db
    .select({ userId: member.userId })
    .from(member)
    .where(
      and(
        eq(member.organizationId, workspaceId),
        eq(member.status, "active"),
        inArray(member.userId, people),
      ),
    );
  if (members.length !== people.length) throw new SchedulingError("invalid_people");
  return parsed.data;
}
