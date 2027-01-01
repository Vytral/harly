import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { db } from "@harly/db";

import { operationPermission } from "@/features/workspaces/operation-permissions";

import { defineAction } from "../define";
import { rejectionConfigShape, stageKindSchema, id } from "../support/schemas";

const moveStageSchema = z
  .object({
    /** Explicit target; otherwise the application from the trigger is used. */
    applicationId: z.string().min(1).optional(),
    /** Preferred: an exact stage of the application's job. */
    toStageId: z.string().min(1).optional(),
    /** Preferred over a name: the job's first active stage of this kind. */
    toStageKind: stageKindSchema.optional(),
    /**
     * Legacy: target by stage name (resolved per job). Kept so existing
     * workflows keep working; prefer `toStageId` or `toStageKind`.
     */
    toStageName: z.string().min(1).optional(),
    ...rejectionConfigShape,
    /** The stage email of a move; absent follows the rule, as before. */
    candidateEmail: z.enum(["rule", "send", "skip"]).optional(),
  })
  .refine(
    (data) => Boolean(data.toStageId || data.toStageKind || data.toStageName),
    { message: "Provide toStageId, toStageKind or toStageName." },
  );

type ResolvedStage = { stageId: string } | { error: string } | null;

/**
 * Resolve the destination once, to a concrete stage id of the application's
 * job. Precedence: id, then kind, then (legacy) name. From here on only the
 * stage id and its stored kind decide behavior.
 */
export async function resolveStageId(
  workspaceId: string,
  applicationId: string,
  config: z.infer<typeof moveStageSchema>,
  requestedDatabase: typeof db | undefined,
): Promise<ResolvedStage> {
  const { applications, db, jobStages, normalizeStageName } = await import("@harly/db");
  const database = requestedDatabase ?? db;
  const { resolveStageByKind } = await import("@/features/pipeline/stage-resolver");
  if (config.toStageId) {
    const [stage] = await database
      .select({ id: jobStages.id })
      .from(jobStages)
      .innerJoin(
        applications,
        and(
          eq(applications.workspaceId, workspaceId),
          eq(applications.id, applicationId),
          eq(applications.jobId, jobStages.jobId),
        ),
      )
      .where(
        and(
          eq(jobStages.workspaceId, workspaceId),
          eq(jobStages.id, config.toStageId),
          isNull(jobStages.archivedAt),
        ),
      )
      .limit(1);
    if (stage?.id) return { stageId: stage.id };
  }
  if (config.toStageKind) {
    const [application] = await database
      .select({ jobId: applications.jobId })
      .from(applications)
      .where(
        and(
          eq(applications.workspaceId, workspaceId),
          eq(applications.id, applicationId),
        ),
      )
      .limit(1);
    if (!application) return null;
    const stage = await resolveStageByKind(database, {
      workspaceId,
      jobId: application.jobId,
      kind: config.toStageKind,
    });
    if (stage) return { stageId: stage.id };
  }
  if (config.toStageName) {
    // The name is the user's own input, so it is matched against active stages
    // only. Terminal behaviour then follows the matched stage's kind. Legacy
    // jobs can hold case variants of one name; an exact match wins, and when
    // only variants match the workflow refuses rather than guess.
    const candidates = await database
      .select({ id: jobStages.id, name: jobStages.name })
      .from(jobStages)
      .innerJoin(
        applications,
        and(
          eq(applications.workspaceId, workspaceId),
          eq(applications.id, applicationId),
          eq(applications.jobId, jobStages.jobId),
        ),
      )
      .where(
        and(
          eq(jobStages.workspaceId, workspaceId),
          isNull(jobStages.archivedAt),
          sql`lower(trim(${jobStages.name})) = lower(trim(${config.toStageName}))`,
        ),
      )
      .orderBy(asc(jobStages.order));

    const wanted = normalizeStageName(config.toStageName);
    const exact = candidates.filter((stage) => normalizeStageName(stage.name) === wanted);
    const matches = exact.length > 0 ? exact : candidates;
    if (matches.length === 1) return { stageId: matches[0]!.id };
    if (matches.length > 1) {
      const names = matches.map((stage) => `"${normalizeStageName(stage.name)}"`).join(", ");
      return {
        error: `Stage name "${wanted}" is ambiguous: it matches more than one stage on this job (${names}). Use toStageId or toStageKind to pick one.`,
      };
    }
    return null;
  }
  return null;
}

/**
 * The stage a `move_stage` step would move to, resolved exactly as the step
 * does. Null when it cannot be resolved; the step itself then fails.
 */
export async function resolveMoveDestination(input: {
  workspaceId: string;
  database: typeof db;
  triggerPayload: Record<string, unknown>;
  config: Record<string, unknown>;
}): Promise<string | null> {
  const { resolveAutomationTarget } = await import("../support/runtime");
  const parsed = moveStageSchema.safeParse(input.config);
  if (!parsed.success) return null;
  const resolved = await resolveAutomationTarget({
    workspaceId: input.workspaceId,
    database: input.database,
    payload: input.triggerPayload,
    actionInput: parsed.data,
    targetFields: ["applicationId"],
  });
  if (!resolved.ok || !resolved.target.applicationId) return null;
  const stage = await resolveStageId(
    input.workspaceId,
    resolved.target.applicationId,
    parsed.data,
    input.database,
  );
  return stage && "stageId" in stage ? stage.stageId : null;
}

export default defineAction<z.infer<typeof moveStageSchema>>({
  id: "move_stage",
  version: 1,
  label: "Move to stage",
  schema: moveStageSchema,
  output: z.object({ applicationId: id, toStageId: id }).passthrough(),
  permission: operationPermission("application.move"),
  category: "candidate",
  effect: "internal_write",
  candidateVisible: true,
  targetFields: ["applicationId"],
  outputFields: ["applicationId", "toStageId"],
  integrationRequirements: [],
  simulation: {
    mode: "fixture",
    scenarios: ["success", "application_not_found"],
    fixture: { applicationId: "sim-application-1", toStageId: "sim-stage-1" },
  },
  manifest: {
    label: "Move stage",
    description: "Move an application to a different pipeline stage in its job.",
    targetPolicy: "trigger",
    inputs: [
      {
        name: "applicationId",
        type: "string",
        required: false,
        description: "Application ID. Inferred from the trigger event when omitted.",
        format: "uuid",
        supportsBinding: true,
      },
      {
        name: "toStageId",
        type: "string",
        required: false,
        description: "Destination stage ID in the job pipeline. Preferred over a stage name. Provide toStageId or toStageKind.",
        format: "uuid",
        supportsBinding: true,
        resourceType: "stage",
      },
      {
        name: "toStageKind",
        type: "string",
        required: false,
        description: "Destination by stage kind: the job's first active stage of this kind. Survives stage renames. A hired stage hires; a rejected stage rejects.",
        enum: ["applied", "screening", "interview", "offer", "hired", "rejected", "withdrawn", "custom"],
        supportsBinding: false,
      },
      {
        name: "rejectionReasonCode",
        type: "string",
        required: false,
        description: "Only when the destination is a rejected stage: reason code from the workspace's rejection reasons. Default: other.",
        maxLength: 64,
        supportsBinding: false,
      },
      {
        name: "rejectionNote",
        type: "string",
        required: false,
        description: "Only when the destination is a rejected stage: internal note, never shown to the candidate.",
        maxLength: 2000,
        supportsBinding: true,
      },
      {
        name: "sendEmail",
        type: "boolean",
        required: false,
        description: "Only when the destination is a rejected stage: email the candidate the rejection. Default: false.",
        supportsBinding: false,
      },
      {
        name: "candidateEmail",
        type: "string",
        required: false,
        description: "The stage email of the move: rule (default) follows the stage and workspace rules, send emails the candidate, skip does not. Where the rule is never, send fails the step and moves nobody. Not used for a rejected destination, which sendEmail decides.",
        enum: ["rule", "send", "skip"],
        supportsBinding: false,
      },
      {
        name: "withoutOfferReason",
        type: "string",
        required: false,
        description: "Only when the destination is a hired stage: why the candidate is hired without an accepted offer. Hiring needs an accepted offer; without one and without this reason the step fails.",
        maxLength: 500,
        supportsBinding: true,
      },
    ],
    outputs: [
      { path: "applicationId", type: "string", nullable: false, description: "Target application ID" },
      { path: "toStageId", type: "string", nullable: false, description: "New stage ID" },
    ],
    examples: [
      {
        description: "Advance candidate to the Technical Interview stage",
        input: { toStageId: { kind: "literal", value: "stage-tech-interview-uuid" } },
      },
    ],
  },
  ui: {
    group: "Pipeline",
    icon: "gear",
    config: [
      { key: "toStageKind", kind: "select", options: ["applied", "screening", "interview", "offer", "hired", "rejected", "withdrawn", "custom"].map((value) => ({ value })) },
      { key: "toStageName", kind: "stage" },
      { key: "candidateEmail", kind: "select", options: [{ value: "rule" }, { value: "send" }, { value: "skip" }] },
      { key: "rejectionReasonCode", kind: "text", maxLength: 64, placeholder: "other" },
      { key: "rejectionNote", kind: "textarea", maxLength: 2000, placeholder: true },
      { key: "sendEmail", kind: "toggle" },
      { key: "withoutOfferReason", kind: "textarea", maxLength: 500, placeholder: true },
    ],
    bindings: [{ path: "stageId", labelKey: "bindings.outputs.stageId", example: "stg_123" }],
  },
  publish: { requires: ["application"] },
  rejects: { input: "toStageKind", equals: "rejected" },
  summarize: (input) =>
    `Move to ${input.toStageName ?? input.toStageKind ?? input.toStageId}`,
  async run(input, ctx) {
    const { db } = await import("@harly/db");
    const { effectiveTarget, runTransitionStep } = await import("../support/runtime");
    const { automationTransitionActor } = await import("@/features/applications/transition-actors");
    const { moveApplicationStageForApi } = await import("@/features/applications/service");
    const { applicationId } = effectiveTarget(ctx);
    if (!applicationId) return { success: false, error: "No application in trigger payload." };

    const resolved = await resolveStageId(ctx.workspaceId, applicationId, input, ctx.database);
    if (!resolved) return { success: false, error: "Target stage not found for this job." };
    if ("error" in resolved) return { success: false, error: resolved.error };

    // A rejection's email is the rejection's own choice (`sendEmail`).
    let notifyCandidate: boolean | undefined;
    if (input.candidateEmail === "send" || input.candidateEmail === "skip") {
      const { jobStages } = await import("@harly/db");
      const [destination] = await (ctx.database ?? db)
        .select({ kind: jobStages.kind })
        .from(jobStages)
        .where(and(eq(jobStages.workspaceId, ctx.workspaceId), eq(jobStages.id, resolved.stageId)));
      if (destination?.kind !== "rejected") notifyCandidate = input.candidateEmail === "send";
    }

    // A hired or rejected destination is a decision: the service routes it
    // through hire / reject, which need their own permission. Rejecting here
    // records reason "other" and sends no email unless configured.
    const result = await runTransitionStep(() =>
      moveApplicationStageForApi({
        workspaceId: ctx.workspaceId,
        applicationId,
        toStageId: resolved.stageId,
        rejection: {
          reasonCode: input.rejectionReasonCode,
          note: input.rejectionNote,
          sendEmail: input.sendEmail,
        },
        withoutOfferReason: input.withoutOfferReason,
        ...(notifyCandidate === undefined ? {} : { notifyCandidate }),
        actor: automationTransitionActor({
          database: ctx.database ?? db,
          workspaceId: ctx.workspaceId,
          actorUserId: ctx.actorUserId,
        }),
        retryOnConflict: true,
        automationRunId: ctx.runId,
        database: ctx.database,
        surface: "automation",
      }),
    );
    if (!result.success) return result;
    return {
      success: true,
      data: { applicationId: result.data.id, toStageId: result.data.currentStageId },
    };
  },
});
