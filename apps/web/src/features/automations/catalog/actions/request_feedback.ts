import { and, desc, eq, ne } from "drizzle-orm";
import { z } from "zod";

import { defineAction } from "../define";
import { emptyToUndef, id } from "../support/schemas";

const requestFeedbackSchema = z
  .object({
    reviewers: z.preprocess(emptyToUndef, z.enum(["members", "job_team", "interview_panel"]).default("job_team")),
    members: z.array(z.string().min(1)).max(10).optional(),
    dueInDays: z.preprocess(emptyToUndef, z.coerce.number().int().min(1).max(60).default(2)),
    note: z.preprocess(emptyToUndef, z.string().trim().max(1000).optional()),
    applicationId: z.preprocess(emptyToUndef, z.string().min(1).optional()),
  })
  .superRefine((input, ctx) => {
    if (input.reviewers === "members" && !input.members?.length) {
      ctx.addIssue({
        code: "custom",
        path: ["members"],
        message: "Choose at least one reviewer, or ask the job's hiring team or the interview panel.",
      });
    }
  });

export default defineAction<z.infer<typeof requestFeedbackSchema>>({
  id: "request_feedback",
  version: 1,
  label: "Request feedback",
  schema: requestFeedbackSchema,
  output: z
    .object({
      applicationId: id,
      requested: z.number().int(),
      alreadyOpen: z.number().int(),
      noAccess: z.number().int(),
      skipped: z.string().optional(),
    })
    .passthrough(),
  permission: "collab:write",
  category: "candidate",
  effect: "internal_write",
  candidateVisible: false,
  targetFields: ["applicationId"],
  outputFields: ["applicationId", "requested", "alreadyOpen", "noAccess", "skipped"],
  integrationRequirements: [],
  simulation: {
    mode: "fixture",
    scenarios: ["success"],
    fixture: { applicationId: "sim-application-1", requested: 2, alreadyOpen: 0, noAccess: 0 },
  },
  mergedOutput: { applicationId: "", requested: 0, alreadyOpen: 0, noAccess: 0, skipped: "candidate_merged" },
  manifest: {
    label: "Request feedback",
    description:
      "Ask named reviewers, the job's hiring team or the interview panel for feedback on the application. Nobody with an open request is asked again.",
    targetPolicy: "trigger_or_override",
    inputs: [
      { name: "reviewers", type: "string", required: false, description: "job_team (default), interview_panel or members.", enum: ["members", "job_team", "interview_panel"], supportsBinding: false },
      { name: "members", type: "array", required: false, description: "Member user IDs, when reviewers is members.", resourceType: "member", supportsBinding: false },
      { name: "dueInDays", type: "number", required: false, description: "Days to answer, 1 to 60. Default 2.", supportsBinding: false },
      { name: "note", type: "string", required: false, description: "Plain text shown to reviewers. It cannot use event data.", maxLength: 1000, supportsBinding: false },
      { name: "applicationId", type: "string", required: false, description: "Application ID. Inferred from trigger if omitted.", format: "uuid", supportsBinding: true },
    ],
    outputs: [
      { path: "applicationId", type: "string", nullable: false, description: "Application" },
      { path: "requested", type: "number", nullable: false, description: "Reviewers asked" },
      { path: "alreadyOpen", type: "number", nullable: false, description: "Reviewers who already had an open request" },
      { path: "noAccess", type: "number", nullable: false, description: "Reviewers left out because they cannot see the job or give feedback" },
      { path: "skipped", type: "string", nullable: true, description: "Why nobody was asked" },
    ],
    examples: [
      { description: "Ask the panel after an interview", input: { reviewers: { kind: "literal", value: "interview_panel" } } },
    ],
  },
  ui: {
    group: "Task",
    icon: "chat",
    config: [
      { key: "reviewers", kind: "select", options: [{ value: "job_team" }, { value: "interview_panel" }, { value: "members" }], defaultValue: "job_team" },
      { key: "members", kind: "member-list", showWhen: { key: "reviewers", value: "members" } },
      { key: "dueInDays", kind: "number", min: 1, max: 60, defaultValue: "2" },
      { key: "note", kind: "textarea", maxLength: 1000, placeholder: true, literalOnly: true },
    ],
    bindings: [{ path: "requested", labelKey: "bindings.outputs.requested", example: "2" }],
  },
  publish: { requiresUnlessBound: { applicationId: "application" } },
  summarize: () => "Request feedback",
  async run(input, ctx) {
    const { db, interviewParticipants, interviews } = await import("@harly/db");
    const { effectiveTarget } = await import("../support/runtime");
    const { candidateGone, hiringTeamOf, loadApplication, withheldFrom } = await import("../support/subject");
    const { requestAutomationFeedback } = await import("@/features/review/feedback-requests");
    const database = ctx.database ?? db;

    const target = effectiveTarget(ctx);
    const application = target.applicationId
      ? await loadApplication(database, ctx.workspaceId, target.applicationId)
      : null;
    if (!application) {
      return { success: false, error: "No application to request feedback on.", errorCode: "FEEDBACK_NO_APPLICATION" };
    }
    const nobody = (skipped: string, alreadyOpen = 0, noAccess = 0) => ({
      success: true,
      data: { applicationId: application.id, requested: 0, alreadyOpen, noAccess, skipped },
    });
    if (application.jobDeletedAt || (await candidateGone(database, ctx.workspaceId, application.candidateId))) {
      return nobody("candidate_unavailable");
    }
    if (application.status !== "active") return nobody("application_closed");

    let reviewerIds: string[] = input.members ?? [];
    if (input.reviewers === "job_team") {
      reviewerIds = await hiringTeamOf(database, ctx.workspaceId, application.jobId);
    } else if (input.reviewers === "interview_panel") {
      const [interview] = await database
        .select({ id: interviews.id, interviewerId: interviews.interviewerId })
        .from(interviews)
        .where(
          and(
            eq(interviews.workspaceId, ctx.workspaceId),
            eq(interviews.applicationId, application.id),
            target.interviewId ? eq(interviews.id, target.interviewId) : ne(interviews.status, "canceled"),
          ),
        )
        .orderBy(desc(interviews.scheduledAt))
        .limit(1);
      if (!interview) return nobody("no_interview");
      const panel = await database
        .select({ userId: interviewParticipants.userId })
        .from(interviewParticipants)
        .where(and(eq(interviewParticipants.interviewId, interview.id), ne(interviewParticipants.role, "observer")));
      reviewerIds = [interview.interviewerId, ...panel.map((row) => row.userId)].filter(
        (userId): userId is string => Boolean(userId),
      );
    }
    if (reviewerIds.length === 0) return nobody("no_eligible_reviewer");

    const note = input.note ?? null;
    const asked = await requestAutomationFeedback({
      workspaceId: ctx.workspaceId,
      actorUserId: ctx.actorUserId,
      applicationId: application.id,
      reviewerIds,
      dueAt: new Date(Date.now() + input.dueInDays * 86_400_000),
      note,
      noteHiddenFrom: note
        ? await withheldFrom(database, { workspaceId: ctx.workspaceId, jobId: application.jobId, userIds: reviewerIds, texts: [note], templates: [] })
        : undefined,
      effectKey: ctx.onceKey ?? ctx.effectKey,
    });
    if (asked.requested.length === 0) {
      return nobody(
        asked.alreadyOpen.length > 0 ? "already_requested" : "no_eligible_reviewer",
        asked.alreadyOpen.length,
        asked.noAccess.length,
      );
    }
    return {
      success: true,
      data: {
        applicationId: application.id,
        requested: asked.requested.length,
        alreadyOpen: asked.alreadyOpen.length,
        noAccess: asked.noAccess.length,
      },
    };
  },
});
