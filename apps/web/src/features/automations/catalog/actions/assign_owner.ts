import { and, count, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";

import { defineAction } from "../define";
import { emptyToUndef, flag, id } from "../support/schemas";

const assignOwnerSchema = z
  .object({
    strategy: z.preprocess(emptyToUndef, z.enum(["rotation", "least_loaded"]).default("rotation")),
    pool: z.preprocess(emptyToUndef, z.enum(["job_team", "members"]).default("job_team")),
    members: z.array(z.string().min(1)).max(50).optional(),
    onlyIfUnowned: flag(true),
    applicationId: z.preprocess(emptyToUndef, z.string().min(1).optional()),
  })
  .superRefine((input, ctx) => {
    if (input.pool === "members" && !input.members?.length) {
      ctx.addIssue({
        code: "custom",
        path: ["members"],
        message: "Choose at least one member to assign, or pick the job's hiring team.",
      });
    }
  });

/** The member after `last` in `ring` that is still in `options`. */
export function nextInRotation(
  ring: readonly string[],
  options: ReadonlySet<string>,
  last: string | null,
  /** The ring is sorted by id, so someone who left it still marks a place. */
  sorted: boolean,
): string | null {
  let start = last ? ring.indexOf(last) + 1 : 0;
  if (last && start === 0 && sorted) {
    const after = ring.findIndex((userId) => userId > last);
    start = after === -1 ? 0 : after;
  }
  for (let step = 0; step < ring.length; step += 1) {
    const userId = ring[(start + step) % ring.length]!;
    if (options.has(userId)) return userId;
  }
  return null;
}

export default defineAction<z.infer<typeof assignOwnerSchema>>({
  id: "assign_owner",
  version: 1,
  label: "Assign application owner",
  schema: assignOwnerSchema,
  output: z
    .object({ applicationId: id, assigned: z.boolean(), ownerId: id.nullable(), skipped: z.string().optional() })
    .passthrough(),
  permission: "candidates:edit",
  category: "candidate",
  effect: "internal_write",
  candidateVisible: false,
  targetFields: ["applicationId"],
  outputFields: ["applicationId", "assigned", "ownerId", "skipped"],
  integrationRequirements: [],
  simulation: {
    mode: "fixture",
    scenarios: ["success"],
    fixture: { applicationId: "sim-application-1", assigned: true, ownerId: "sim-user-1" },
  },
  mergedOutput: { applicationId: "", assigned: false, ownerId: null, skipped: "candidate_merged" },
  manifest: {
    label: "Assign application owner",
    description:
      "Give the application an owner, in turns or by who has the fewest active applications. Only active members who can see the job are picked.",
    targetPolicy: "trigger_or_override",
    inputs: [
      { name: "strategy", type: "string", required: false, description: "rotation (default) or least_loaded.", enum: ["rotation", "least_loaded"], supportsBinding: false },
      { name: "pool", type: "string", required: false, description: "job_team (default) or members.", enum: ["job_team", "members"], supportsBinding: false },
      { name: "members", type: "array", required: false, description: "Member user IDs, when pool is members. Rotation follows this order.", resourceType: "member", supportsBinding: false },
      { name: "onlyIfUnowned", type: "boolean", required: false, description: "Default true: leave an application that already has an owner.", supportsBinding: false },
      { name: "applicationId", type: "string", required: false, description: "Application ID. Inferred from trigger if omitted.", format: "uuid", supportsBinding: true },
    ],
    outputs: [
      { path: "applicationId", type: "string", nullable: false, description: "Application" },
      { path: "assigned", type: "boolean", nullable: false, description: "Whether the owner changed" },
      { path: "ownerId", type: "string", nullable: true, description: "Owner after the step" },
      { path: "skipped", type: "string", nullable: true, description: "Why nothing changed" },
    ],
    examples: [
      { description: "Rotate new applications through the hiring team", input: { strategy: { kind: "literal", value: "rotation" } } },
    ],
  },
  ui: {
    group: "Pipeline",
    icon: "check-circle",
    config: [
      { key: "strategy", kind: "select", options: [{ value: "rotation" }, { value: "least_loaded" }], defaultValue: "rotation" },
      { key: "pool", kind: "select", options: [{ value: "job_team" }, { value: "members" }], defaultValue: "job_team" },
      { key: "members", kind: "member-list", showWhen: { key: "pool", value: "members" } },
      { key: "onlyIfUnowned", kind: "toggle", defaultValue: "true" },
    ],
    bindings: [{ path: "ownerId", labelKey: "bindings.outputs.ownerId", example: "usr_123" }],
  },
  publish: { requiresUnlessBound: { applicationId: "application" } },
  summarize: () => "Assign an owner",
  async run(input, ctx) {
    const { activityEvents, applications, candidates, db, jobs, workflowRotationCursors } = await import("@harly/db");
    const { effectiveTarget } = await import("../support/runtime");
    const { activeMembersAmong, candidateGone, hiringTeamOf, loadApplication } = await import("../support/subject");
    const { assignApplicationOwners } = await import("@/features/applications/ownership");
    const { jobsAccessibleToMember, loadJobAccessTargets } = await import("@/features/jobs/member-access");
    const database = ctx.database ?? db;

    const applicationId = effectiveTarget(ctx).applicationId;
    const application = applicationId ? await loadApplication(database, ctx.workspaceId, applicationId) : null;
    if (!application) {
      return { success: false, error: "No application to assign.", errorCode: "ASSIGN_NO_APPLICATION" };
    }
    const result = (assigned: boolean, ownerId: string | null, skipped?: string) => ({
      success: true,
      data: { applicationId: application.id, assigned, ownerId, ...(skipped ? { skipped } : {}) },
    });
    const onceKey = ctx.onceKey ?? ctx.effectKey;
    const earlier = async (executor: typeof db) => {
      const [row] = await executor
        .select({ metadata: activityEvents.metadata })
        .from(activityEvents)
        .where(
          and(
            eq(activityEvents.workspaceId, ctx.workspaceId),
            eq(activityEvents.entityId, application.id),
            eq(activityEvents.type, "application.owner_changed"),
            sql`${activityEvents.metadata}->>'effectKey' = ${onceKey}`,
          ),
        )
        .limit(1);
      return row ? ((row.metadata as { toOwnerId?: string }).toOwnerId ?? null) : null;
    };
    const before = await earlier(database);
    if (before) return result(true, before);
    if (application.jobDeletedAt || (await candidateGone(database, ctx.workspaceId, application.candidateId))) {
      return result(false, application.ownerId, "candidate_unavailable");
    }
    if (input.onlyIfUnowned && application.ownerId) return result(false, application.ownerId, "already_owned");

    // Read before the transaction: these use connections of their own.
    const ring =
      input.pool === "members"
        ? [...new Set(input.members)]
        : await hiringTeamOf(database, ctx.workspaceId, application.jobId);
    const targets = await loadJobAccessTargets(ctx.workspaceId, [application.jobId]);
    const eligible: string[] = [];
    for (const userId of await activeMembersAmong(database, ctx.workspaceId, ring)) {
      const visible = await jobsAccessibleToMember({
        workspaceId: ctx.workspaceId,
        userId,
        permission: "candidates:view",
        targets,
      });
      if (visible.has(application.jobId)) eligible.push(userId);
    }
    if (eligible.length === 0) return result(false, application.ownerId, "no_eligible_member");

    const nodeId = ctx.nodeId ?? "step";
    let kept: { ownerId: string | null; skipped: string } | null = null;
    const assignment = await assignApplicationOwners({
      workspaceId: ctx.workspaceId,
      actorUserId: ctx.actorUserId,
      applicationIds: [application.id],
      ownerId: null,
      effectKey: onceKey,
      automated: true,
      automationParentRunId: ctx.runId,
      choose: async (tx, locked) => {
        const current = locked[0]!.ownerId;
        const key = and(
          eq(workflowRotationCursors.workspaceId, ctx.workspaceId),
          eq(workflowRotationCursors.workflowId, ctx.workflowId!),
          eq(workflowRotationCursors.nodeId, nodeId),
        );
        // Every application of this step takes its turn behind this row.
        await tx
          .insert(workflowRotationCursors)
          .values({ workspaceId: ctx.workspaceId, workflowId: ctx.workflowId!, nodeId })
          .onConflictDoNothing();
        const [cursor] = await tx.select().from(workflowRotationCursors).where(key).for("update");
        const done = await earlier(tx as unknown as typeof db);
        if (done) {
          kept = { ownerId: done, skipped: "" };
          return null;
        }
        if (input.onlyIfUnowned && current) {
          kept = { ownerId: current, skipped: "already_owned" };
          return null;
        }
        let options = new Set(eligible.filter((userId) => userId !== current));
        if (options.size === 0) {
          kept = { ownerId: current, skipped: "already_owned" };
          return null;
        }
        if (input.strategy === "least_loaded") {
          const loads = await tx
            .select({ userId: applications.ownerId, total: count() })
            .from(applications)
            .innerJoin(candidates, and(eq(candidates.id, applications.candidateId), isNull(candidates.deletedAt)))
            .innerJoin(jobs, and(eq(jobs.id, applications.jobId), isNull(jobs.deletedAt)))
            .where(
              and(
                eq(applications.workspaceId, ctx.workspaceId),
                eq(applications.status, "active"),
                inArray(applications.ownerId, [...options]),
              ),
            )
            .groupBy(applications.ownerId);
          const load = new Map(loads.map((row) => [row.userId, row.total]));
          const least = Math.min(...[...options].map((userId) => load.get(userId) ?? 0));
          options = new Set([...options].filter((userId) => (load.get(userId) ?? 0) === least));
        }
        const ownerId = nextInRotation(ring, options, cursor?.lastUserId ?? null, input.pool === "job_team")!;
        await tx.update(workflowRotationCursors).set({ lastUserId: ownerId, updatedAt: new Date() }).where(key);
        return { ownerId };
      },
    });
    if (assignment.changed.length > 0) return result(true, (await earlier(database)) ?? null);
    const outcome = kept as { ownerId: string | null; skipped: string } | null;
    if (outcome && !outcome.skipped) return result(true, outcome.ownerId);
    return result(false, outcome?.ownerId ?? application.ownerId, outcome?.skipped ?? "already_owned");
  },
});
