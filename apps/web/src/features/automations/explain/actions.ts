import "server-only";

/**
 * What each action would do, asked without doing it. Nothing here may write,
 * queue, reserve, call a provider or the AI: every function only reads. The
 * checks come in the worker's order (`runtime/worker.ts`).
 */
import { and, asc, eq, gt, inArray, isNull, sql } from "drizzle-orm";

import {
  applications,
  candidateTags,
  db,
  documents,
  emailSuppressions,
  emailTemplates,
  interviewInvitations,
  interviewTemplates,
  interviews,
  member,
  offers,
  user,
  workflowDocumentTemplates,
  workflowExternalActionBuckets,
  workflowRotationCursors,
  workspaceAutomationExternalActionBuckets,
  workspaceAutomationPolicies,
  workspaceSecrets,
  workspaceSettings,
} from "@harly/db";

import { decide } from "@/features/comms/decide";
import { getTranslations } from "@/i18n/server";
import { interpolateTemplate, interpolateTemplateHtml, type TemplateValues } from "@/features/email-templates/interpolate";
import { templateHtmlToPlainText } from "@/features/email-templates/plain-text";
import { sanitizeTemplateHtml } from "@/features/email-templates/template-html.server";
import { actorHasPermission as viewerHasPermission, type WorkspaceSearchActor } from "@/features/search/scope";
import { getWorkspaceCalStatus } from "@/lib/cal/config";
import { getWorkspaceChatConfig } from "@/lib/notify/config";
import { getWorkspaceSlackConfig } from "@/lib/slack/config";
import { getWorkspaceTelegramConfig } from "@/lib/telegram/config";
import { seesOfferTerms } from "@/features/workspaces/connection-view";

import { ACTION_ENTRIES } from "../catalog/generated";
import type { AutomationTarget } from "../catalog/define";
import { nextInRotation } from "../catalog/actions/assign_owner";
import { resolveStageId } from "../catalog/actions/move_stage";
import { loadTemplateValues, resolveAutomationTarget, resolveWorkflowRecipient, targetFromTrigger } from "../catalog/support/runtime";
import { activeMembersAmong, candidateGone, hiringTeamOf, loadApplication, withheldFrom } from "../catalog/support/subject";
import type { JsonValue, WorkflowNode } from "../definition/schema-v2";
import { rejectionHold } from "../rejection-hold";
import { actorCanActOnRecords, actorHasPermission } from "../runtime/workflow-permissions";
import { secretNamesInInput } from "../secrets/references";
import type { ActionType, WorkflowEvent } from "../schema";
import { maySee } from "./access";
import type { ActionExplanation, ActionOutcome, MessagePreview, Params, Reason } from "./types";
import { display, loadNames } from "./values";

export type ActionEnv = {
  /** Who is looking. */
  viewer: WorkspaceSearchActor;
  /** Who the run would act as. */
  runAsId: string;
  workflowId: string | null;
  triggerEvent: WorkflowEvent;
  payload: Record<string, unknown>;
  /** Sample data: there is no record to look anything up about. */
  synthetic: TemplateValues | null;
  now: Date;
  /** When the past event happened; decides what a later withdrawal stops. */
  occurredAt?: Date;
  sourceEventId?: string | null;
  maxExternalActionsPerMinute: number;
};

type Draft = {
  outcome: ActionOutcome;
  reasons: Reason[];
  values: ActionExplanation["values"];
  message?: MessagePreview;
  recipients?: string[];
  until?: string;
};

type Step = {
  env: ActionEnv;
  node: Extract<WorkflowNode, { type: "action" }>;
  input: Record<string, unknown>;
  target: AutomationTarget;
  out: Draft;
  /** Renders a template the way the real send does, with what the viewer may read. */
  render: (text: string) => Promise<string>;
  renderHtml: (html: string) => Promise<string>;
  say: (code: string, params?: Params) => void;
  end: (outcome: ActionOutcome, code: string, params?: Params) => void;
};

/** Null: a reserved type with no handler. */
type Describer = ((step: Step) => Promise<void>) | null;

const ACTIONS = new Map(ACTION_ENTRIES.map((entry) => [entry.id as string, entry]));

const HIDDEN = "•••";
const OFFER_KEYS = ["offer_salary", "offer_expiry", "offer_start_date"] as const;

const text = (value: unknown) => (typeof value === "string" ? value : "");
const plain = (html: string) => templateHtmlToPlainText(sanitizeTemplateHtml(html));

async function memberNames(workspaceId: string, ids: readonly string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const rows = await db
    .select({ name: user.name })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(and(eq(member.organizationId, workspaceId), inArray(member.userId, [...ids])))
    .orderBy(asc(user.name), asc(user.id));
  return rows.map((row) => row.name);
}

/** Candidate, application and job of the step, or an end when there is none. */
async function application(step: Step) {
  const { applicationId } = step.target;
  const row = applicationId ? await loadApplication(db, step.env.viewer.workspaceId, applicationId) : null;
  if (!row) step.end("fail", "no_application");
  return row;
}

function needsCandidate(step: Step): boolean {
  if (step.target.candidateId) return true;
  step.end("fail", "no_candidate");
  return false;
}

/** The address a mail step writes to, and whether delivery would take it. */
async function candidateMail(step: Step, requested: string | undefined) {
  const { viewer } = step.env;
  const ctx = { workspaceId: viewer.workspaceId, database: db } as Parameters<typeof resolveWorkflowRecipient>[0];
  const { candidate } = await loadTemplateValues(templateContext(step.env), step.target);
  const recipient = await resolveWorkflowRecipient(ctx, requested, candidate?.email);
  if (!recipient.ok) {
    step.end("fail", recipient.errorCode === "RECIPIENT_NOT_ALLOWED" ? "recipient_not_allowed" : "no_address");
    return null;
  }
  const { candidateId, applicationId } = step.target;
  const toCandidate = Boolean(candidate && recipient.email === candidate.email);
  if (toCandidate && candidateId) {
    const decision = (
      await decide({
        workspaceId: viewer.workspaceId,
        actorUserId: null,
        surface: "automation",
        event: { kind: "candidate_message", applicationId, candidateId, purpose: "automation", transactional: false },
        now: step.env.now,
      })
    ).candidate;
    if (decision && !decision.send) step.end("skip", `email_${decision.reason}`);
    else if (decision?.send && decision.sendAt) {
      // The step itself may already wait longer than the email would.
      const sendAt = decision.sendAt.toISOString();
      if (!step.out.until || sendAt > step.out.until) step.out.until = sendAt;
      step.say("email_held");
    }
  } else {
    const [blocked] = await db
      .select({ reason: emailSuppressions.reason })
      .from(emailSuppressions)
      .where(and(eq(emailSuppressions.workspaceId, viewer.workspaceId), eq(emailSuppressions.email, recipient.email.toLowerCase())))
      .limit(1);
    if (blocked) step.end("skip", "email_suppressed");
  }
  return recipient.email;
}

function templateContext(env: ActionEnv) {
  return {
    workspaceId: env.viewer.workspaceId,
    database: db,
    actorUserId: env.runAsId,
    triggerEvent: env.triggerEvent,
    triggerPayload: env.payload,
    effectKey: "dry-run",
    runId: "dry-run",
  };
}

const chat: Describer = async (step) => {
  const { workspaceId } = step.env.viewer;
  step.out.message = { body: await step.render(text(step.input.message)) };
  const connected =
    step.node.actionType === "send_telegram"
      ? await getWorkspaceTelegramConfig(workspaceId)
      : ((await getWorkspaceSlackConfig(workspaceId)) ?? (await getWorkspaceChatConfig(workspaceId)));
  if (!connected) step.end("fail", "chat_not_connected");
  else step.say("chat_would_post");
};

const tags =
  (mode: "add" | "remove"): Describer =>
  async (step) => {
    if (!needsCandidate(step) || step.env.synthetic) return;
    const [existing] = await db
      .select({ id: candidateTags.id })
      .from(candidateTags)
      .where(
        and(
          eq(candidateTags.workspaceId, step.env.viewer.workspaceId),
          eq(candidateTags.candidateId, step.target.candidateId!),
          eq(candidateTags.label, text(step.input.label)),
        ),
      )
      .limit(1);
    if (mode === "add" && existing) step.end("skip", "tag_already_there");
    if (mode === "remove" && !existing) step.end("skip", "tag_not_there");
  };

async function stageEmail(step: Step, toStageId: string, kind: "stage_move" | "rejection" | "reactivation") {
  const sendEmail = step.input.sendEmail;
  const decision = await decide({
    workspaceId: step.env.viewer.workspaceId,
    actorUserId: step.env.runAsId,
    surface: "automation",
    choice: sendEmail === true ? "send" : sendEmail === false ? "skip" : "default",
    event: { kind, applicationId: step.target.applicationId!, toStageId, fromStageId: null },
    now: step.env.now,
  });
  const candidate = decision.candidate;
  if (!candidate) return;
  if (candidate.send) step.say("stage_email_sent");
  else step.say(`email_${candidate.reason}`);
}

const moveStage: Describer = async (step) => {
  if (step.env.synthetic) return;
  const row = await application(step);
  if (!row) return;
  const { workspaceId } = step.env.viewer;
  const resolved = await resolveStageId(workspaceId, row.id, step.input as Parameters<typeof resolveStageId>[2], db);
  if (!resolved) return step.end("fail", "stage_not_found");
  if ("error" in resolved) return step.end("fail", "stage_ambiguous");
  const [current] = await db
    .select({ stageId: applications.currentStageId })
    .from(applications)
    .where(and(eq(applications.workspaceId, workspaceId), eq(applications.id, row.id)));
  if (current?.stageId === resolved.stageId) return step.end("skip", "already_in_stage");
  const names = await loadNames(step.env.viewer, [resolved.stageId]);
  step.say("moves_to", { stage: display(resolved.stageId, names) });
  // `fromStageId` decides whether the move is forward.
  const decision = await decide({
    workspaceId,
    actorUserId: step.env.runAsId,
    surface: "automation",
    choice: step.input.sendEmail === true ? "send" : step.input.sendEmail === false ? "skip" : "default",
    event: { kind: "stage_move", applicationId: row.id, fromStageId: current?.stageId ?? null, toStageId: resolved.stageId },
    now: step.env.now,
  });
  if (decision.candidate?.send) step.say("stage_email_sent");
  else if (decision.candidate) step.say(`email_${decision.candidate.reason}`);
};

const setStatus: Describer = async (step) => {
  if (step.env.synthetic) return;
  const row = await application(step);
  if (!row) return;
  const status = text(step.input.status);
  if (row.status === status) return step.end("skip", "already_in_status");
  const needed = status === "rejected" ? "candidates:reject" : "candidates:move";
  const allowed = await actorHasPermission(db, step.env.viewer.workspaceId, step.env.runAsId, needed);
  if (!allowed.ok) return step.end("fail", "creator_permission");
  const [current] = await db
    .select({ stageId: applications.currentStageId })
    .from(applications)
    .where(eq(applications.id, row.id));
  if (current?.stageId && (status === "rejected" || status === "active")) {
    await stageEmail(step, current.stageId, status === "rejected" ? "rejection" : "reactivation");
  }
};

const assignOwner: Describer = async (step) => {
  if (step.env.synthetic) return;
  const row = await application(step);
  if (!row) return;
  const { workspaceId } = step.env.viewer;
  if (step.input.onlyIfUnowned && row.ownerId) return step.end("skip", "already_owned");
  const ring =
    step.input.pool === "members"
      ? [...new Set((step.input.members as string[] | undefined) ?? [])]
      : await hiringTeamOf(db, workspaceId, row.jobId);
  const { jobsAccessibleToMember, loadJobAccessTargets } = await import("@/features/jobs/member-access");
  const targets = await loadJobAccessTargets(workspaceId, [row.jobId]);
  const eligible: string[] = [];
  for (const userId of await activeMembersAmong(db, workspaceId, ring)) {
    const visible = await jobsAccessibleToMember({ workspaceId, userId, permission: "candidates:view", targets });
    if (visible.has(row.jobId)) eligible.push(userId);
  }
  if (eligible.length === 0) return step.end("skip", "no_eligible_member");
  if (step.input.strategy !== "least_loaded" && step.env.workflowId) {
    const [cursor] = await db
      .select({ lastUserId: workflowRotationCursors.lastUserId })
      .from(workflowRotationCursors)
      .where(
        and(
          eq(workflowRotationCursors.workspaceId, workspaceId),
          eq(workflowRotationCursors.workflowId, step.env.workflowId),
          eq(workflowRotationCursors.nodeId, step.node.id),
        ),
      );
    const next = nextInRotation(ring, new Set(eligible), cursor?.lastUserId ?? null, step.input.pool !== "members");
    if (next) {
      step.out.recipients = await memberNames(workspaceId, [next]);
      return step.say("next_in_rotation");
    }
  }
  step.out.recipients = await memberNames(workspaceId, eligible);
  step.say("one_of_eligible");
};

const notifyTeam: Describer = async (step) => {
  const { workspaceId } = step.env.viewer;
  const title = await step.render(text(step.input.title));
  const body = await step.render(text(step.input.body));
  step.out.message = { subject: title, body };
  if (step.env.synthetic) return;
  const { candidateId, applicationId } = step.target;
  if (candidateId && (await candidateGone(db, workspaceId, candidateId))) return step.end("skip", "candidate_gone");
  const row = applicationId ? await loadApplication(db, workspaceId, applicationId) : null;
  const jobId = row?.jobId ?? step.target.jobId;
  const named = [
    ...(step.input.toOwner && row?.ownerId ? [row.ownerId] : []),
    ...(step.input.toJobTeam && jobId ? await hiringTeamOf(db, workspaceId, jobId) : []),
    ...((step.input.members as string[] | undefined) ?? []),
  ];
  const recipients = await activeMembersAmong(db, workspaceId, [...new Set(named)]);
  if (recipients.length === 0) return step.end("skip", "no_recipient");
  const withheld = await withheldFrom(db, {
    workspaceId,
    jobId,
    userIds: recipients,
    texts: [title, body],
    templates: [text(step.input.title), text(step.input.body)],
  });
  if (withheld.size > 0) step.say("withheld_private", { count: withheld.size });
  const allowed = recipients.filter((id) => !withheld.has(id));
  if (allowed.length === 0) return step.end("skip", "no_recipient");
  const { team } = await decide({
    workspaceId,
    actorUserId: null,
    surface: "automation",
    event: {
      kind: "team",
      type: "automation.team_notice",
      applicationId: row?.id,
      candidateId: candidateId ?? undefined,
      jobId: jobId ?? undefined,
      recipients: allowed,
    },
  });
  if (team.length === 0) return step.end("skip", "no_access");
  if (team.length < allowed.length) step.say("some_without_access", { count: allowed.length - team.length });
  step.out.recipients = await memberNames(workspaceId, team.map((entry) => entry.userId));
};

const inAppAlert: Describer = async (step) => {
  const { workspaceId } = step.env.viewer;
  step.out.message = {
    subject: await step.render(text(step.input.title)),
    body: await step.render(text(step.input.body)),
  };
  const recipientId = text(step.input.recipientUserId) || step.env.runAsId;
  const names = await memberNames(workspaceId, [recipientId]);
  if (names.length === 0) return step.end("fail", "recipient_not_member");
  step.out.recipients = names;
  if (step.env.synthetic || !step.target.candidateId) return;
  const { candidateMentionRecipients } = await import("@/features/candidates/mention-visibility");
  const allowed = await candidateMentionRecipients(db, { workspaceId, candidateId: step.target.candidateId, userIds: [recipientId] });
  if (!allowed.has(recipientId)) step.end("fail", "recipient_no_access");
};

const requestFeedback: Describer = async (step) => {
  if (step.env.synthetic) return;
  const row = await application(step);
  if (!row) return;
  if (row.status !== "active") return step.end("skip", "application_closed");
  const { workspaceId } = step.env.viewer;
  if (step.input.reviewers === "interview_panel") return step.say("interview_panel");
  const reviewers =
    step.input.reviewers === "job_team"
      ? await hiringTeamOf(db, workspaceId, row.jobId)
      : ((step.input.members as string[] | undefined) ?? []);
  const active = await activeMembersAmong(db, workspaceId, reviewers);
  if (active.length === 0) return step.end("skip", "no_eligible_member");
  step.out.recipients = await memberNames(workspaceId, active);
};

const sendEmail: Describer = async (step) => {
  const { workspaceId } = step.env.viewer;
  let subject = text(step.input.subject);
  let body = text(step.input.body);
  if (step.input.templateId) {
    const [template] = await db
      .select({ subject: emailTemplates.subject, body: emailTemplates.body })
      .from(emailTemplates)
      .where(and(eq(emailTemplates.workspaceId, workspaceId), eq(emailTemplates.id, text(step.input.templateId))))
      .limit(1);
    if (!template && (!subject || !body)) return step.end("fail", "template_missing");
    subject ||= template?.subject ?? "";
    body ||= template?.body ?? "";
  }
  if (!subject.trim() || !body.trim()) return step.end("fail", "email_incomplete");
  step.out.message = { subject: await step.render(subject), body: plain(await step.renderHtml(body)) };
  if (step.env.synthetic) {
    step.out.message.to = text(step.input.toEmail) || "alex@example.com";
    return;
  }
  const to = await candidateMail(step, text(step.input.toEmail) || undefined);
  if (to) step.out.message.to = to;
};

const bookingLink: Describer = async (step) => {
  const status = await getWorkspaceCalStatus(step.env.viewer.workspaceId, db);
  if (!status.enabled || !status.bookingUrl?.startsWith("https:")) return step.end("fail", "cal_not_configured");
  const subject = text(step.input.subject) || "Choose a time to meet with {{company_name}}";
  const body = text(step.input.body) || "Pick a time that works for you: {{booking_link}}";
  step.out.message = { subject: await step.render(subject), body: plain(await step.renderHtml(body)) };
  if (step.env.synthetic) return;
  const to = await candidateMail(step, text(step.input.toEmail) || undefined);
  if (to) step.out.message.to = to;
};

const PLACEHOLDER = /\{\{\s*secrets\.[^}]+\}\}/g;

/** Fills every variable but the secrets, which are never read here. */
async function keepingSecrets(step: Step, template: string): Promise<string> {
  const parts = template.split(PLACEHOLDER);
  const kept = template.match(PLACEHOLDER) ?? [];
  const rendered = await Promise.all(parts.map((part) => step.render(part)));
  return rendered.map((part, index) => part + (kept[index] ?? "")).join("");
}

const httpRequest: Describer = async (step) => {
  const headers = Object.entries((step.input.headers ?? {}) as Record<string, string>);
  const lines = [`${text(step.input.method)} ${text(step.input.url)}`];
  for (const [name, value] of headers) lines.push(`${name}: ${await keepingSecrets(step, String(value))}`);
  if (step.input.body !== undefined) lines.push("", await keepingSecrets(step, text(step.input.body)));
  step.out.message = { body: lines.join("\n") };
  const names = [...secretNamesInInput(step.input)];
  if (names.length === 0) return;
  const rows = await db
    .select({ name: workspaceSecrets.name })
    .from(workspaceSecrets)
    .where(and(eq(workspaceSecrets.workspaceId, step.env.viewer.workspaceId), inArray(workspaceSecrets.name, names)));
  const stored = new Set(rows.map((row) => row.name));
  const missing = names.filter((name) => !stored.has(name));
  if (missing.length > 0) step.end("fail", "secret_missing", { names: missing.join(", ") });
  else step.say("secrets_hidden", { names: names.join(", ") });
};

const schedulingLink: Describer = async (step) => {
  if (step.env.synthetic) return;
  const row = await application(step);
  if (!row) return;
  if (row.status !== "active" || row.jobStatus === "closed" || row.jobDeletedAt) return step.end("skip", "application_closed");
  const { workspaceId } = step.env.viewer;
  const templateId = text(step.input.templateId);
  if (templateId) {
    const [template] = await db
      .select({ id: interviewTemplates.id })
      .from(interviewTemplates)
      .where(and(eq(interviewTemplates.workspaceId, workspaceId), eq(interviewTemplates.id, templateId), isNull(interviewTemplates.archivedAt)));
    if (!template) return step.end("fail", "interview_type_gone");
    const [open] = await db
      .select({ id: interviewInvitations.id })
      .from(interviewInvitations)
      .where(
        and(
          eq(interviewInvitations.workspaceId, workspaceId),
          eq(interviewInvitations.applicationId, row.id),
          eq(interviewInvitations.templateId, templateId),
          eq(interviewInvitations.status, "open"),
          gt(interviewInvitations.expiresAt, step.env.now),
        ),
      );
    if (open) return step.end("skip", "already_invited");
  }
  step.say("candidate_is_told");
};

const existingInterview: Describer = async (step) => {
  if (step.env.synthetic) return;
  if (!step.target.interviewId) return step.end("fail", "no_interview");
  const [interview] = await db
    .select({ status: interviews.status })
    .from(interviews)
    .where(and(eq(interviews.workspaceId, step.env.viewer.workspaceId), eq(interviews.id, step.target.interviewId)));
  if (!interview || interview.status === "canceled") return step.end("skip", "interview_canceled");
  step.say("candidate_is_told");
};

const tellsCandidate: Describer = async (step) => {
  if (step.env.synthetic) return;
  if (await application(step)) step.say("candidate_is_told");
};

const forApplication: Describer = async (step) => {
  if (step.env.synthetic) return;
  await application(step);
};

const generateDocument: Describer = async (step) => {
  if (step.input.templateId) {
    const [template] = await db
      .select({ name: workflowDocumentTemplates.name })
      .from(workflowDocumentTemplates)
      .where(
        and(
          eq(workflowDocumentTemplates.workspaceId, step.env.viewer.workspaceId),
          eq(workflowDocumentTemplates.id, text(step.input.templateId)),
        ),
      );
    if (!template && !step.input.body) return step.end("fail", "template_missing");
  }
  if (step.input.title) step.out.message = { subject: await step.render(text(step.input.title)) };
  await forApplication(step);
};

const signature: Describer = async (step) => {
  if (step.input.subject || step.input.message) {
    step.out.message = {
      subject: await step.render(text(step.input.subject)),
      body: await step.render(text(step.input.message)),
    };
  }
  if (step.env.synthetic) return;
  if (!(await application(step))) return;
  if (step.input.documentId) {
    const [document] = await db
      .select({ id: documents.id })
      .from(documents)
      .where(and(eq(documents.workspaceId, step.env.viewer.workspaceId), eq(documents.id, text(step.input.documentId))));
    if (!document) return step.end("fail", "document_missing");
  }
  step.say("candidate_is_told");
};

const sendOffer: Describer = async (step) => {
  if (step.env.synthetic) return;
  if (!step.target.offerId) return step.end("fail", "no_offer");
  const [offer] = await db
    .select({ status: offers.status })
    .from(offers)
    .where(and(eq(offers.workspaceId, step.env.viewer.workspaceId), eq(offers.id, step.target.offerId)));
  if (!offer) return step.end("fail", "no_offer");
  if (offer.status === "sent" || offer.status === "accepted") return step.end("skip", "offer_already_sent");
  step.say("candidate_is_told");
};

const erase: Describer = async (step) => {
  if (!needsCandidate(step) || step.env.synthetic) return;
  if (step.input.executionMode !== "automatic") return step.say("erase_needs_approval");
  const [settings] = await db
    .select({ enabled: workspaceSettings.dataRetentionEnabled })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, step.env.viewer.workspaceId));
  if (!settings?.enabled) return step.end("fail", "retention_disabled");
  step.say("erase_permanent");
};

const message =
  (subjectKey: string | null, bodyKey: string): Describer =>
  async (step) => {
    step.out.message = {
      ...(subjectKey ? { subject: await step.render(text(step.input[subjectKey])) } : {}),
      body: await step.render(text(step.input[bodyKey])),
    };
    needsCandidate(step);
  };

const createTask: Describer = async (step) => {
  step.out.message = {
    subject: await step.render(text(step.input.title)),
    body: await step.render(text(step.input.description)),
  };
  const offset = step.input.dueOffsetDays;
  if (typeof offset === "number") step.out.until = new Date(step.env.now.getTime() + offset * 86_400_000).toISOString();
  step.out.recipients = await memberNames(step.env.viewer.workspaceId, [text(step.input.ownerId) || step.env.runAsId]);
};

/** One per action type: a new action does not compile without saying what a test shows. */
export const ACTION_DESCRIBERS: Record<ActionType, Describer> = {
  add_note: message(null, "body"),
  add_tag: tags("add"),
  ai_decide: null,
  ai_score: async (step) => {
    step.say("ai_not_called");
    await forApplication(step);
  },
  ai_summarize: null,
  assign_owner: assignOwner,
  cancel_interview: existingInterview,
  create_offer: forApplication,
  create_task: createTask,
  erase_candidate_data: erase,
  generate_document: generateDocument,
  http_request: httpRequest,
  move_stage: moveStage,
  notify_team: notifyTeam,
  remove_tag: tags("remove"),
  request_documents: tellsCandidate,
  request_feedback: requestFeedback,
  reschedule_interview: existingInterview,
  schedule_interview: tellsCandidate,
  send_booking_link: bookingLink,
  send_discord: chat,
  send_document_for_signature: signature,
  send_email: sendEmail,
  send_in_app_alert: inAppAlert,
  send_offer: sendOffer,
  send_scheduling_link: schedulingLink,
  send_slack: chat,
  send_telegram: chat,
  set_status: setStatus,
};

const OFFER_INPUTS = new Set(["salaryAmount", "currency", "salaryPeriod", "equity", "notes"]);
/** Inputs shown as a preview of the message instead. */
const MESSAGE_INPUTS = new Set(["subject", "body", "message", "title", "description", "headers", "url", "method"]);

async function inputValues(step: Step, mayReadOffers: boolean): Promise<Draft["values"]> {
  const entry = ACTIONS.get(step.node.actionType);
  const fields = entry?.ui.config ?? [];
  const names = await loadNames(step.env.viewer, fields.map((field) => step.input[field.key]));
  const values: Draft["values"] = [];
  for (const field of fields) {
    const value = step.input[field.key];
    if (value === undefined || value === "" || value === null) continue;
    if (MESSAGE_INPUTS.has(field.key) && step.out.message) continue;
    if (!mayReadOffers && step.node.actionType === "create_offer" && OFFER_INPUTS.has(field.key)) {
      values.push({ key: field.key, text: HIDDEN });
      continue;
    }
    let shown = display(value, names);
    const byId = async (table: typeof emailTemplates | typeof documents | typeof interviewTemplates | typeof workflowDocumentTemplates) => {
      const [row] = await db
        .select({ name: table.name })
        .from(table)
        .where(and(eq(table.workspaceId, step.env.viewer.workspaceId), sql`${table.id}::text = ${String(value)}`));
      return row?.name;
    };
    if (field.kind === "email-template") shown = (await byId(emailTemplates)) ?? shown;
    else if (field.kind === "document") shown = (await byId(documents)) ?? shown;
    else if (field.kind === "interview-type") shown = (await byId(interviewTemplates)) ?? shown;
    else if (field.kind === "document-template") shown = (await byId(workflowDocumentTemplates)) ?? shown;
    else if (field.kind === "text" || field.kind === "textarea") shown = await step.render(shown);
    else if (Array.isArray(value) && value.some((item) => typeof item === "object")) shown = String(value.length);
    values.push({ key: field.key, text: shown });
  }
  return values;
}

/** Whether the workspace's per-minute limits would make an outside call wait. */
async function limitReached(env: ActionEnv): Promise<boolean> {
  const { workspaceId } = env.viewer;
  const minute = new Date(Math.floor(env.now.getTime() / 60_000) * 60_000);
  const [[policy], [workspaceBucket], [bucket]] = await Promise.all([
    db
      .select({ limit: workspaceAutomationPolicies.maxExternalActionsPerMinute })
      .from(workspaceAutomationPolicies)
      .where(eq(workspaceAutomationPolicies.workspaceId, workspaceId)),
    db
      .select({ reserved: workspaceAutomationExternalActionBuckets.reserved })
      .from(workspaceAutomationExternalActionBuckets)
      .where(
        and(
          eq(workspaceAutomationExternalActionBuckets.workspaceId, workspaceId),
          eq(workspaceAutomationExternalActionBuckets.bucketStart, minute),
        ),
      ),
    env.workflowId
      ? db
          .select({ reserved: workflowExternalActionBuckets.reserved })
          .from(workflowExternalActionBuckets)
          .where(
            and(
              eq(workflowExternalActionBuckets.workspaceId, workspaceId),
              eq(workflowExternalActionBuckets.workflowId, env.workflowId),
              eq(workflowExternalActionBuckets.bucketStart, minute),
            ),
          )
      : Promise.resolve([]),
  ]);
  return Boolean(
    (policy && (workspaceBucket?.reserved ?? 0) >= policy.limit) || (bucket?.reserved ?? 0) >= env.maxExternalActionsPerMinute,
  );
}

/**
 * A test on a candidate makes up the interview, offer or task of the event. Such
 * a made-up record is no target: looking it up would fail.
 */
function storedRecords(payload: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(payload).filter(([, value]) => {
      const id = typeof value === "string" ? value : (value as { id?: unknown } | null)?.id;
      return !(typeof id === "string" && id.startsWith("sample-"));
    }),
  );
}

export async function explainAction(
  env: ActionEnv,
  node: Extract<WorkflowNode, { type: "action" }>,
  input: Record<string, JsonValue>,
): Promise<ActionExplanation> {
  const out: Draft = { outcome: "run", reasons: [], values: [] };
  const { workspaceId } = env.viewer;
  const found = ACTIONS.get(node.actionType);
  const entry = found?.version === node.toolVersion ? found : undefined;
  const end = (outcome: ActionOutcome, code: string, params?: Params) => {
    out.outcome = outcome;
    out.reasons.push({ code, params });
  };
  const done = (): ActionExplanation => out;
  if (!entry) {
    end("fail", "action_unavailable");
    return done();
  }
  const parsed = entry.schema.safeParse(input);
  if (!parsed.success) {
    end("fail", "invalid_input", { field: parsed.error.issues[0]?.path.join(".") ?? "" });
    return done();
  }
  const data = parsed.data as Record<string, unknown>;

  const allowed = await actorHasPermission(db, workspaceId, env.runAsId, entry.permission);
  if (!allowed.ok) {
    end("fail", "creator_permission");
    return done();
  }

  const records = storedRecords(env.payload);
  let target = targetFromTrigger(records);
  if (!env.synthetic) {
    const resolved = await resolveAutomationTarget({ workspaceId, payload: records, actionInput: data, targetFields: entry.targetFields });
    if (!resolved.ok) {
      // A step may name another record; say nothing about one out of reach.
      if (!(await maySee(env.viewer, targetFromTrigger(records)))) end("fail", "outside_your_access");
      else if (resolved.merged) end(entry.mergedOutput ? "skip" : "fail", "candidate_merged");
      else end("fail", "target_invalid");
      return done();
    }
    target = resolved.target;
    if (!(await maySee(env.viewer, target))) {
      end("fail", "outside_your_access");
      return done();
    }
    const scope = await actorCanActOnRecords(db, workspaceId, env.runAsId, target);
    if (!scope.ok) {
      end("fail", "creator_scope");
      return done();
    }
    const hold = await rejectionHold({
      workspaceId,
      run: {
        parentRunId: null,
        triggerEvent: env.triggerEvent,
        triggerPayload: env.payload,
        sourceEventId: env.sourceEventId,
        startedAt: env.occurredAt ?? env.now,
      },
      actionType: node.actionType,
      input: data,
      targetFields: entry.targetFields,
      now: env.now,
    });
    if (hold) {
      end(hold.kind === "wait" ? "wait" : "stop", `hold_${hold.code.toLowerCase()}`);
      if (hold.kind === "wait") out.until = hold.until.toISOString();
      else return done();
    }
  }

  const mayReadOffers = seesOfferTerms(env.viewer.permissions);
  let values: TemplateValues | null = env.synthetic;
  const templateValues = async () => {
    if (!values) {
      values = (await loadTemplateValues(templateContext(env), target)).values;
      // A test may stand on a candidate who has not applied anywhere.
      if (!values.job_title) {
        const t = await getTranslations("features.automations.explain");
        values = { ...values, job_title: t("noJob") };
      }
      if (!mayReadOffers) {
        for (const key of OFFER_KEYS) if (values[key]) values = { ...values, [key]: HIDDEN };
      }
    }
    return values;
  };
  const step: Step = {
    env,
    node,
    input: data,
    target,
    out,
    render: async (template) => interpolateTemplate(template, await templateValues()),
    renderHtml: async (html) => interpolateTemplateHtml(html, await templateValues()),
    say: (code, params) => void out.reasons.push({ code, params }),
    end,
  };

  await ACTION_DESCRIBERS[node.actionType]?.(step);
  out.values = await inputValues(step, mayReadOffers);
  if (out.outcome === "run" && entry.effect === "external_write" && (await limitReached(env))) {
    end("wait", "rate_limit_now");
  }
  return done();
}
