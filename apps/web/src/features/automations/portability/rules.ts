/**
 * What every setting of an automation means outside its own workspace. A new
 * action, input or condition field needs a rule here; `rules.test.ts` fails
 * until it has one.
 */
import type { ActionType } from "../schema";

/** Workspace records a setting can point at, matched again on import. */
export const RESOURCES = [
  "member",
  "stage",
  "stageName",
  "job",
  "emailTemplate",
  "documentTemplate",
  "document",
  "interviewType",
  "rejectionReason",
  "secret",
] as const;
export type Resource = (typeof RESOURCES)[number];

export type Rule =
  /** A setting that means the same everywhere. */
  | "keep"
  /** Written text, kept without addresses, phone numbers and credentials. */
  | "text"
  /** A fixed recipient address: only a variable such as {{candidate.email}} travels. */
  | "email"
  /** Named recipients: people, never exported. */
  | "recipients"
  /** One candidate, application, interview, offer or channel of this workspace. */
  | "record"
  /** Personal data compared by a condition. */
  | "person"
  /** Offer terms: only for someone who manages offers. */
  | "offerTerm"
  | "url"
  | "headers"
  | "body"
  /** A link inside Harly. */
  | "path"
  | "secretNames"
  | "templateSnapshot"
  | "attachments"
  | { ref: Resource };

const ref = (resource: Resource): Rule => ({ ref: resource });
const target = { applicationId: "record", candidateId: "record" } as const;
const rejection = {
  rejectionReasonCode: ref("rejectionReason"),
  rejectionNote: "text",
  sendEmail: "keep",
  withoutOfferReason: "text",
} as const;
const email = { toEmail: "email", subject: "text", body: "text" } as const;

export const ACTION_RULES: Record<ActionType, Record<string, Rule>> = {
  add_note: { body: "text", content: "text", candidateId: "record" },
  add_tag: { label: "text", candidateId: "record" },
  remove_tag: { label: "text", candidateId: "record" },
  ai_decide: {},
  ai_summarize: {},
  ai_score: { applicationId: "record" },
  assign_owner: {
    strategy: "keep",
    pool: "keep",
    members: ref("member"),
    onlyIfUnowned: "keep",
    applicationId: "record",
  },
  cancel_interview: { interviewId: "record", reason: "text" },
  create_offer: {
    applicationId: "record",
    title: "text",
    salary: "offerTerm",
    salaryAmount: "offerTerm",
    currency: "offerTerm",
    salaryPeriod: "offerTerm",
    equity: "offerTerm",
    startDate: "offerTerm",
    expiresAt: "offerTerm",
    notes: "offerTerm",
  },
  create_task: {
    title: "text",
    description: "text",
    priority: "keep",
    dueDate: "keep",
    dueOffsetDays: "keep",
    ownerId: ref("member"),
    assigneeId: ref("member"),
    jobId: ref("job"),
    ...target,
  },
  erase_candidate_data: { candidateId: "record", executionMode: "keep" },
  generate_document: {
    applicationId: "record",
    templateId: ref("documentTemplate"),
    templateSnapshot: "templateSnapshot",
    title: "text",
    documentTitle: "text",
    body: "text",
    variables: "text",
    attachments: "attachments",
  },
  http_request: {
    url: "url",
    method: "keep",
    headers: "headers",
    body: "body",
    secretRefs: "secretNames",
    secretName: ref("secret"),
  },
  move_stage: {
    applicationId: "record",
    toStageId: ref("stage"),
    toStageKind: "keep",
    toStageName: ref("stageName"),
    candidateEmail: "keep",
    ...rejection,
  },
  set_status: { applicationId: "record", status: "keep", ...rejection },
  notify_team: {
    toOwner: "keep",
    toJobTeam: "keep",
    members: ref("member"),
    title: "text",
    body: "text",
    ...target,
  },
  request_documents: { applicationId: "record", items: "text", dueAt: "keep", instructions: "text" },
  request_feedback: {
    reviewers: "keep",
    members: ref("member"),
    dueInDays: "keep",
    note: "text",
    applicationId: "record",
  },
  reschedule_interview: { interviewId: "record", scheduledAt: "keep", durationMins: "keep", location: "text" },
  schedule_interview: {
    ...target,
    interviewerId: ref("member"),
    interviewerIds: ref("member"),
    type: "keep",
    mode: "keep",
    meetingProvider: "keep",
    scheduledAt: "keep",
    durationMins: "keep",
    title: "text",
    location: "text",
    notes: "text",
  },
  send_booking_link: { ...email, ...target, eventTypeId: "text" },
  send_document_for_signature: {
    documentId: ref("document"),
    documentRequestId: "record",
    recipientEmail: "email",
    recipientName: "recipients",
    recipients: "recipients",
    signers: "recipients",
    subject: "text",
    message: "text",
  },
  send_discord: { message: "text", channelId: "record" },
  send_email: { templateId: ref("emailTemplate"), ...email, candidateId: "record" },
  send_in_app_alert: { recipientUserId: ref("member"), title: "text", body: "text", href: "path" },
  send_offer: { offerId: "record" },
  send_scheduling_link: { templateId: ref("interviewType"), applicationId: "record" },
  send_slack: { message: "text", channel: "record" },
  send_telegram: { message: "text", chatId: "record" },
};

export const TRIGGER_FILTER_RULES: Record<string, Rule> = {
  jobId: ref("job"),
  tagLabel: "text",
  stageId: ref("stage"),
  toStageId: ref("stage"),
  fromStageId: ref("stage"),
  stageName: ref("stageName"),
  toStageName: ref("stageName"),
  stageKind: "keep",
  toStageKind: "keep",
  timeThreshold: "keep",
  runAgain: "keep",
  source: "keep",
  status: "keep",
  candidateId: "record",
  applicationId: "record",
  endpointId: "record",
};

export const FIELD_RULES: Record<string, Rule> = {
  "ai.evidenceCoverage": "keep",
  "ai.recommendation": "keep",
  "ai.score": "keep",
  "ai.scoreStatus": "keep",
  "ai.summary": "text",
  "application.appliedAt": "keep",
  "application.currentStageId": ref("stage"),
  "application.daysInStage": "keep",
  "application.hasOpenInvitation": "keep",
  "application.hasUpcomingInterview": "keep",
  "application.jobId": ref("job"),
  "application.ownerId": ref("member"),
  "application.source": "keep",
  "application.stageKind": "keep",
  "application.status": "keep",
  "candidate.email": "person",
  "candidate.firstName": "person",
  "candidate.headline": "text",
  "candidate.lastName": "person",
  "candidate.location": "text",
  "candidate.preferredEmailLocale": "keep",
  "candidate.tagLabels": "text",
  "job.department": "text",
  "job.employmentType": "keep",
  "job.experienceLevel": "text",
  "job.location": "text",
  "job.title": "text",
  "job.workplaceType": "keep",
  "trigger.applicationId": "record",
  "trigger.candidateId": "record",
  "trigger.interview.id": "record",
  "trigger.jobId": ref("job"),
  "trigger.toStageId": ref("stage"),
  "trigger.toStageKind": "keep",
  "trigger.toStageName": ref("stageName"),
};

const ID_LIKE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

export const holdsId = (value: unknown): boolean => ID_LIKE.test(JSON.stringify(value) ?? "");

/** A filter or field the catalogue does not name is carried unless it looks like an id. */
export const unknownRule = (value: unknown): Rule => (holdsId(value) ? "record" : "text");
