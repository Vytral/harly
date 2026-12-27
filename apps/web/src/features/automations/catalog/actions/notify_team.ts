import { z } from "zod";

import { interpolateTemplate } from "@/features/email-templates/interpolate";

import { defineAction } from "../define";
import { emptyToUndef, flag } from "../support/schemas";

const notifyTeamSchema = z
  .object({
    toOwner: flag(false),
    toJobTeam: flag(false),
    members: z.array(z.string().min(1)).max(50).optional(),
    title: z.string().trim().min(1).max(160),
    body: z.preprocess(emptyToUndef, z.string().trim().max(2000).optional()),
    candidateId: z.preprocess(emptyToUndef, z.string().min(1).optional()),
    applicationId: z.preprocess(emptyToUndef, z.string().min(1).optional()),
  })
  .superRefine((input, ctx) => {
    if (!input.toOwner && !input.toJobTeam && !input.members?.length) {
      ctx.addIssue({
        code: "custom",
        path: ["toOwner"],
        message: "Choose who to notify: the application owner, the job's hiring team or named members.",
      });
    }
  });

export default defineAction<z.infer<typeof notifyTeamSchema>>({
  id: "notify_team",
  version: 1,
  label: "Notify the team",
  schema: notifyTeamSchema,
  output: z
    .object({
      notified: z.number().int(),
      noAccess: z.number().int(),
      withheld: z.number().int(),
      skipped: z.string().optional(),
    })
    .passthrough(),
  permission: "collab:write",
  category: "messaging",
  effect: "internal_write",
  candidateVisible: false,
  targetFields: ["candidateId", "applicationId"],
  outputFields: ["notified", "noAccess", "withheld", "skipped"],
  integrationRequirements: [],
  simulation: {
    mode: "fixture",
    scenarios: ["success"],
    fixture: { notified: 2, noAccess: 0, withheld: 0 },
  },
  mergedOutput: { notified: 0, noAccess: 0, withheld: 0, skipped: "candidate_merged" },
  manifest: {
    label: "Notify the team",
    description:
      "Send an internal notice to the application owner, the job's hiring team or named members. Each person only gets it if they can open the record.",
    targetPolicy: "trigger_or_override",
    inputs: [
      { name: "toOwner", type: "boolean", required: false, description: "Notify the application owner.", supportsBinding: false },
      { name: "toJobTeam", type: "boolean", required: false, description: "Notify the job's hiring team.", supportsBinding: false },
      { name: "members", type: "array", required: false, description: "Member user IDs to notify.", resourceType: "member", supportsBinding: false },
      { name: "title", type: "string", required: true, description: "Notice title.", format: "template_string", maxLength: 160, supportsBinding: true },
      { name: "body", type: "string", required: false, description: "Notice text.", format: "template_string", maxLength: 2000, supportsBinding: true },
      { name: "candidateId", type: "string", required: false, description: "Candidate ID. Inferred from trigger if omitted.", format: "uuid", supportsBinding: true },
      { name: "applicationId", type: "string", required: false, description: "Application ID. Inferred from trigger if omitted.", format: "uuid", supportsBinding: true },
    ],
    outputs: [
      { path: "notified", type: "number", nullable: false, description: "People who got the notice" },
      { path: "noAccess", type: "number", nullable: false, description: "People left out because they cannot open the record" },
      { path: "withheld", type: "number", nullable: false, description: "People left out because the text repeats private scoring criteria, or quotes an offer they may not see" },
      { path: "skipped", type: "string", nullable: true, description: "Why nobody was notified" },
    ],
    examples: [
      {
        description: "Tell the owner and the hiring team",
        input: {
          toOwner: { kind: "literal", value: true },
          toJobTeam: { kind: "literal", value: true },
          title: { kind: "literal", value: "{{candidate_full_name}} is ready for a decision" },
        },
      },
    ],
  },
  ui: {
    group: "Communication",
    icon: "envelope",
    config: [
      { key: "toOwner", kind: "toggle", defaultValue: "false" },
      { key: "toJobTeam", kind: "toggle", defaultValue: "false" },
      { key: "members", kind: "member-list" },
      { key: "title", kind: "text", required: true, maxLength: 160, placeholder: true },
      { key: "body", kind: "textarea", maxLength: 2000, placeholder: true },
    ],
    bindings: [{ path: "notified", labelKey: "bindings.outputs.notified", example: "2" }],
  },
  summarize: (input) => `Notify the team: ${input.title}`,
  async run(input, ctx) {
    const { db } = await import("@harly/db");
    const { effectiveTarget, loadTemplateValues } = await import("../support/runtime");
    const { activeMembersAmong, candidateGone, hiringTeamOf, loadApplication, withheldFrom } = await import("../support/subject");
    const { notify } = await import("@/features/comms/notify");
    const database = ctx.database ?? db;

    const target = effectiveTarget(ctx);
    const nobody = (skipped: string, noAccess = 0, withheld = 0) => ({
      success: true,
      data: { notified: 0, noAccess, withheld, skipped },
    });
    if (target.candidateId && (await candidateGone(database, ctx.workspaceId, target.candidateId))) {
      return nobody("candidate_unavailable");
    }
    const application = target.applicationId
      ? await loadApplication(database, ctx.workspaceId, target.applicationId)
      : null;
    const jobId = application?.jobId ?? target.jobId;

    const named = [
      ...(input.toOwner && application?.ownerId ? [application.ownerId] : []),
      ...(input.toJobTeam && jobId ? await hiringTeamOf(database, ctx.workspaceId, jobId) : []),
      ...(input.members ?? []),
    ];
    const recipients = await activeMembersAmong(database, ctx.workspaceId, [...new Set(named)]);
    if (recipients.length === 0) return nobody("no_recipient");

    const { values } = await loadTemplateValues(ctx, target);
    const title = interpolateTemplate(input.title, values);
    const body = input.body === undefined ? undefined : interpolateTemplate(input.body, values);
    const withheld = await withheldFrom(database, {
      workspaceId: ctx.workspaceId,
      jobId,
      userIds: recipients,
      texts: [title, body ?? ""],
      templates: [input.title, input.body ?? ""],
    });
    const allowed = recipients.filter((userId) => !withheld.has(userId));
    if (allowed.length === 0) return nobody("private_text", 0, withheld.size);

    const { team } = await notify(
      {
        workspaceId: ctx.workspaceId,
        // A workflow may tell the person it runs as, so nobody is left out as the actor.
        actorUserId: null,
        actorId: ctx.actorUserId,
        surface: "automation",
        event: {
          kind: "team",
          type: "automation.team_notice",
          applicationId: application?.id,
          candidateId: target.candidateId ?? undefined,
          jobId: jobId ?? undefined,
          recipients: allowed,
        },
        notificationType: "automation.team_notice",
        title,
        body,
        href: target.candidateId
          ? `/dashboard/candidates/${target.candidateId}${application ? `?application=${application.id}` : ""}`
          : jobId
            ? `/dashboard/jobs/${jobId}`
            : "/dashboard",
        metadata: { source: "workflow", runId: ctx.runId },
        dedupeKey: ctx.onceKey ?? ctx.effectKey,
      },
      database,
    );
    if (team.length === 0) return nobody("no_access", allowed.length, withheld.size);
    return {
      success: true,
      data: { notified: team.length, noAccess: allowed.length - team.length, withheld: withheld.size },
    };
  },
});
