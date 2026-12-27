import "server-only";

import { and, asc, eq, isNull } from "drizzle-orm";
import { z } from "zod";

import { db, interviewTemplates } from "@harly/db";

import { isUuid } from "@/lib/is-uuid";

import { authorizeScheduling, checkedRules, SchedulingError, type SchedulingContext } from "./access";

/** Interview types: reusable booking rules. Editing one never changes a sent link. */

const inputSchema = z.object({
  id: z.string().optional(),
  name: z.string().trim().min(1).max(120),
  publicName: z.string().trim().max(120).nullable().default(null),
  rules: z.unknown(),
});

const columns = {
  id: interviewTemplates.id,
  name: interviewTemplates.name,
  publicName: interviewTemplates.publicName,
  rules: interviewTemplates.rules,
};

export async function listTemplates(ctx: SchedulingContext) {
  await authorizeScheduling(ctx);
  return db
    .select(columns)
    .from(interviewTemplates)
    .where(
      and(eq(interviewTemplates.workspaceId, ctx.workspaceId), isNull(interviewTemplates.archivedAt)),
    )
    .orderBy(asc(interviewTemplates.name));
}

export async function saveTemplate(ctx: SchedulingContext, input: z.input<typeof inputSchema>) {
  await authorizeScheduling(ctx);
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) throw new SchedulingError("invalid");
  const { id, name } = parsed.data;
  const publicName = parsed.data.publicName || null;
  const rules = { ...(await checkedRules(ctx.workspaceId, parsed.data.rules)), publicName };
  if (id === undefined) {
    const [created] = await db
      .insert(interviewTemplates)
      .values({ workspaceId: ctx.workspaceId, name, publicName, rules, createdById: ctx.actorUserId })
      .returning(columns);
    return created!;
  }
  const [updated] = isUuid(id)
    ? await db
        .update(interviewTemplates)
        .set({ name, publicName, rules, updatedAt: new Date() })
        .where(
          and(
            eq(interviewTemplates.workspaceId, ctx.workspaceId),
            eq(interviewTemplates.id, id),
            isNull(interviewTemplates.archivedAt),
          ),
        )
        .returning(columns)
    : [];
  if (!updated) throw new SchedulingError("not_found");
  return updated;
}

export async function archiveTemplate(ctx: SchedulingContext, id: string): Promise<void> {
  await authorizeScheduling(ctx);
  const [archived] = isUuid(id)
    ? await db
        .update(interviewTemplates)
        .set({ archivedAt: new Date() })
        .where(and(eq(interviewTemplates.workspaceId, ctx.workspaceId), eq(interviewTemplates.id, id)))
        .returning({ id: interviewTemplates.id })
    : [];
  if (!archived) throw new SchedulingError("not_found");
}
