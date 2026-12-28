import "server-only";

import { and, asc, count, eq, isNull, not, or, sql } from "drizzle-orm";
import { z } from "zod";

import { db, interviewTemplates, jobs, jobStages } from "@harly/db";

import { jobInScopeSql, type ActorAccess } from "@/features/workspaces/actor-access";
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

/**
 * A type is shared: changing or archiving it changes what is offered by default
 * on every job and stage that names it. A role limited to some jobs may do so
 * only while all of those are its own.
 */
async function requireDefaultsInScope(workspaceId: string, templateId: string, actor: ActorAccess) {
  const mine = jobInScopeSql(actor, jobs.id);
  if (!mine) return;
  const [outside] = await db
    .select({ id: jobs.id })
    .from(jobs)
    .where(
      and(
        eq(jobs.workspaceId, workspaceId),
        isNull(jobs.deletedAt),
        or(
          eq(jobs.interviewTemplateId, templateId),
          sql`exists (select 1 from ${jobStages} where ${and(
            eq(jobStages.jobId, jobs.id),
            eq(jobStages.interviewTemplateId, templateId),
            isNull(jobStages.archivedAt),
          )})`,
        ),
        not(mine),
      ),
    )
    .limit(1);
  if (outside) throw new SchedulingError("type_in_use");
}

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
  const actor = await authorizeScheduling(ctx);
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
  if (isUuid(id)) await requireDefaultsInScope(ctx.workspaceId, id, actor);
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

/** Archived types stop being anyone's default; invitations already sent keep their copy. */
export async function archiveTemplate(ctx: SchedulingContext, id: string): Promise<void> {
  const actor = await authorizeScheduling(ctx);
  if (!isUuid(id)) throw new SchedulingError("not_found");
  await requireDefaultsInScope(ctx.workspaceId, id, actor);
  await db.transaction(async (tx) => {
    const [archived] = await tx
      .update(interviewTemplates)
      .set({ archivedAt: new Date() })
      .where(and(eq(interviewTemplates.workspaceId, ctx.workspaceId), eq(interviewTemplates.id, id)))
      .returning({ id: interviewTemplates.id });
    if (!archived) throw new SchedulingError("not_found");
    await tx
      .update(jobs)
      .set({ interviewTemplateId: null })
      .where(and(eq(jobs.workspaceId, ctx.workspaceId), eq(jobs.interviewTemplateId, id)));
    await tx
      .update(jobStages)
      .set({ interviewTemplateId: null })
      .where(and(eq(jobStages.workspaceId, ctx.workspaceId), eq(jobStages.interviewTemplateId, id)));
  });
}

/** How many jobs and stages offer each type by default. */
export async function templateUsage(ctx: SchedulingContext): Promise<Record<string, { jobs: number; stages: number }>> {
  await authorizeScheduling(ctx);
  const [byJob, byStage] = await Promise.all([
    db
      .select({ id: jobs.interviewTemplateId, total: count() })
      .from(jobs)
      .where(and(eq(jobs.workspaceId, ctx.workspaceId), isNull(jobs.deletedAt)))
      .groupBy(jobs.interviewTemplateId),
    db
      .select({ id: jobStages.interviewTemplateId, total: count() })
      .from(jobStages)
      .where(and(eq(jobStages.workspaceId, ctx.workspaceId), isNull(jobStages.archivedAt)))
      .groupBy(jobStages.interviewTemplateId),
  ]);
  const usage: Record<string, { jobs: number; stages: number }> = {};
  for (const row of byJob) if (row.id) (usage[row.id] ??= { jobs: 0, stages: 0 }).jobs = row.total;
  for (const row of byStage) if (row.id) (usage[row.id] ??= { jobs: 0, stages: 0 }).stages = row.total;
  return usage;
}

export type StarterTemplate = {
  name: string;
  type: "screening" | "technical" | "final";
  durationMins: number;
};

/**
 * A few types to start from, made only when somebody asks and only while the
 * workspace has none. The person asking is set as the interviewer to edit.
 * Returns how many were made.
 */
export async function createStarterTemplates(
  ctx: SchedulingContext,
  starters: readonly StarterTemplate[],
): Promise<number> {
  await authorizeScheduling(ctx);
  const values = await Promise.all(
    starters.map(async (starter) => ({
      workspaceId: ctx.workspaceId,
      name: starter.name,
      createdById: ctx.actorUserId,
      rules: await checkedRules(ctx.workspaceId, {
        v: 1,
        type: starter.type,
        mode: "video",
        durationMins: starter.durationMins,
        groups: [{ mode: "all", userIds: [ctx.actorUserId] }],
      }),
    })),
  );
  return db.transaction(async (tx) => {
    const key = `interview-templates:${ctx.workspaceId}`;
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
    const [existing] = await tx
      .select({ id: interviewTemplates.id })
      .from(interviewTemplates)
      .where(and(eq(interviewTemplates.workspaceId, ctx.workspaceId), isNull(interviewTemplates.archivedAt)))
      .limit(1);
    if (existing || values.length === 0) return 0;
    await tx.insert(interviewTemplates).values(values);
    return values.length;
  });
}
