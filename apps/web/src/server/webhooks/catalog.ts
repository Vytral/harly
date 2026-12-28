import "server-only";

import { EVENT_REGISTRY } from "@/server/events/registry";

import { buildWebhookEnvelope, WEBHOOK_EVENTS, type WebhookEvent } from "./events";

/**
 * The event catalogue: what each webhook event means, when it is sent and an
 * example. `docs/developers/webhook-events.mdx`, `GET /api/v1/webhooks/events`
 * and the OpenAPI `webhooks` section are all built from this file, and
 * `catalog.test.ts` checks it against the events and payload schemas.
 */
export type CatalogEntry = {
  group: CatalogGroup;
  /** What the event means. */
  meaning: string;
  /** When Harly sends it. */
  sentWhen: string;
  /** Example `data` of the envelope. Synthetic. */
  data: Record<string, unknown>;
};

export const CATALOG_GROUPS = [
  "Applications",
  "Candidates",
  "Interviews",
  "Offers",
  "Feedback",
  "Tasks",
  "Documents",
  "Jobs",
  "Evaluations",
  "Integrations",
  "Email",
  "Imports",
  "Automations",
] as const;
export type CatalogGroup = (typeof CATALOG_GROUPS)[number];

const AT = "2027-03-01T09:00:00.000Z";
const APPLICATION_ID = "0c0f3b52-1c43-4b0a-9a57-6a3a0a1f0001";
const CANDIDATE_ID = "0c0f3b52-1c43-4b0a-9a57-6a3a0a1f0002";
const JOB_ID = "0c0f3b52-1c43-4b0a-9a57-6a3a0a1f0003";
const USER_ID = "user_example_recruiter";
const STAGE_ID = "0c0f3b52-1c43-4b0a-9a57-6a3a0a1f0004";

const application = {
  id: APPLICATION_ID,
  candidateId: CANDIDATE_ID,
  jobId: JOB_ID,
  currentStageId: STAGE_ID,
  status: "active",
  source: "careers_page",
  pipelineOrder: 1,
  ownerId: USER_ID,
  appliedAt: AT,
  createdAt: AT,
  updatedAt: AT,
};
const applicationBase = { application, candidate: { id: CANDIDATE_ID }, job: { id: JOB_ID } };

const candidate = {
  id: CANDIDATE_ID,
  firstName: "Alex",
  lastName: "Example",
  email: "alex@example.com",
  phone: null,
  location: "Berlin",
  headline: "Backend engineer",
  createdAt: AT,
  updatedAt: AT,
};

const invitation = {
  invitationId: "0c0f3b52-1c43-4b0a-9a57-6a3a0a1f000b",
  applicationId: APPLICATION_ID,
  candidateId: CANDIDATE_ID,
  jobId: JOB_ID,
  expiresAt: AT,
};

const interview = {
  id: "0c0f3b52-1c43-4b0a-9a57-6a3a0a1f0005",
  applicationId: APPLICATION_ID,
  candidateId: CANDIDATE_ID,
  jobId: JOB_ID,
  interviewerId: USER_ID,
  panelIds: [],
  title: "Technical interview",
  type: "technical",
  mode: "video",
  status: "scheduled",
  scheduledAt: AT,
  durationMins: 60,
};

const offer = {
  id: "0c0f3b52-1c43-4b0a-9a57-6a3a0a1f0006",
  applicationId: APPLICATION_ID,
  candidateId: CANDIDATE_ID,
  jobId: JOB_ID,
  status: "sent",
  title: "Backend engineer",
  salaryAmount: 70000,
  currency: "EUR",
  salaryPeriod: "year",
  startDate: AT,
  expiresAt: AT,
  createdAt: AT,
  updatedAt: AT,
};
const offerData = {
  offer,
  application: { id: APPLICATION_ID },
  candidate: { id: CANDIDATE_ID },
  job: { id: JOB_ID },
};

const task = {
  id: "0c0f3b52-1c43-4b0a-9a57-6a3a0a1f0007",
  title: "Send the case study",
  status: "todo",
  priority: "medium",
  dueDate: AT,
  ownerId: USER_ID,
  candidateId: CANDIDATE_ID,
  applicationId: APPLICATION_ID,
  jobId: JOB_ID,
};

const signature = {
  document: { id: "0c0f3b52-1c43-4b0a-9a57-6a3a0a1f0008" },
  provider: "native",
  envelopeId: "envelope_example",
  // Present when the document belongs to an application.
  application: { id: APPLICATION_ID },
  candidate: { id: CANDIDATE_ID },
};

const job = { id: JOB_ID, title: "Backend engineer", status: "open", department: "Engineering" };

function entry(
  group: CatalogGroup,
  meaning: string,
  sentWhen: string,
  data: Record<string, unknown>,
): CatalogEntry {
  return { group, meaning, sentWhen, data };
}

export const WEBHOOK_CATALOG: Record<WebhookEvent, CatalogEntry> = {
  "application.created": entry(
    "Applications",
    "A new application exists.",
    "From any channel: career page, portal, public API, REST, MCP, talent pool or Add candidate. Not for imported history.",
    {
      application,
      candidate: { id: CANDIDATE_ID, email: "alex@example.com", name: "Alex Example" },
      job: { id: JOB_ID, title: "Backend engineer" },
      source: "careers_page",
    },
  ),
  "application.stage_changed": entry(
    "Applications",
    "An application moved to another pipeline stage.",
    "On every move, whoever or whatever made it.",
    { ...applicationBase, fromStageId: STAGE_ID, toStageId: STAGE_ID, status: "active" },
  ),
  "application.status_changed": entry(
    "Applications",
    "The status of an application changed.",
    "When it becomes active, on hold, hired, rejected or withdrawn.",
    { ...applicationBase, fromStatus: "active", toStatus: "on_hold" },
  ),
  "application.hired": entry(
    "Applications",
    "A candidate was hired.",
    "When the application is marked as hired, by hand or by an accepted offer.",
    { ...applicationBase },
  ),
  "application.rejected": entry(
    "Applications",
    "An application was rejected.",
    "When the decision is recorded. The candidate may be told later, or not yet.",
    { ...applicationBase, rejection: { reasonCode: "not_a_match" } },
  ),
  "application.withdrawn": entry(
    "Applications",
    "An application was withdrawn.",
    "When the candidate or a recruiter withdraws it, or because the candidate was hired for another role.",
    { ...applicationBase },
  ),
  "application.owner_changed": entry(
    "Applications",
    "The owner of an application changed.",
    "When an owner is assigned, replaced or removed. Ids only.",
    { application: { id: APPLICATION_ID }, fromOwnerId: null, toOwnerId: USER_ID },
  ),
  "candidate.created": entry(
    "Candidates",
    "A candidate record was created.",
    "When a new person is added, or a removed one is restored by adding them again.",
    { candidate },
  ),
  "candidate.updated": entry(
    "Candidates",
    "A candidate profile changed.",
    "When profile fields are edited by the team, the candidate or the API.",
    { candidate },
  ),
  "candidate.referred": entry(
    "Candidates",
    "Someone referred a candidate.",
    "When a referral is recorded.",
    {
      referral: {
        id: "0c0f3b52-1c43-4b0a-9a57-6a3a0a1f0009",
        candidateId: CANDIDATE_ID,
        jobId: JOB_ID,
        referredById: USER_ID,
        note: "Worked together before.",
        featured: false,
        createdAt: AT,
      },
    },
  ),
  "candidate.referral_deleted": entry(
    "Candidates",
    "A referral was removed.",
    "When a referral, or the job it was for, is deleted.",
    { referralId: "0c0f3b52-1c43-4b0a-9a57-6a3a0a1f0009", candidateId: CANDIDATE_ID },
  ),
  "candidate.tag_added": entry(
    "Candidates",
    "A tag was added to a candidate.",
    "When a person, an automation or the API adds it. Ids only.",
    { candidate: { id: CANDIDATE_ID }, tagId: "0c0f3b52-1c43-4b0a-9a57-6a3a0a1f000a" },
  ),
  "candidate.tag_removed": entry(
    "Candidates",
    "A tag was removed from a candidate.",
    "When a person, an automation or the API removes it. Ids only.",
    { candidate: { id: CANDIDATE_ID }, tagId: "0c0f3b52-1c43-4b0a-9a57-6a3a0a1f000a" },
  ),
  "interview.scheduled": entry(
    "Interviews",
    "An interview was booked.",
    "When the team schedules it or the candidate books a time.",
    { interview },
  ),
  "interview.rescheduled": entry(
    "Interviews",
    "An interview changed.",
    "When its time or details change.",
    { interview },
  ),
  "interview.canceled": entry("Interviews", "An interview was canceled.", "When it is canceled.", {
    interview: { ...interview, status: "canceled" },
  }),
  "interview.completed": entry(
    "Interviews",
    "An interview took place.",
    "When it is marked as completed.",
    { interview: { ...interview, status: "completed" } },
  ),
  "interview.no_show": entry(
    "Interviews",
    "The candidate did not attend.",
    "When the interview is marked as a no-show.",
    { interview: { ...interview, status: "no_show" } },
  ),
  "interview_invitation.created": entry(
    "Interviews",
    "A candidate was invited to book an interview.",
    "When the invitation is made in Harly, by the API, an assistant or an automation. Ids and times only; the booking link is never sent.",
    invitation,
  ),
  "interview_invitation.booked": entry(
    "Interviews",
    "A candidate booked a time.",
    "When the booking is made. `interview.scheduled` is sent too. Moving or cancelling it later sends `interview.rescheduled` or `interview.canceled`.",
    { ...invitation, interviewId: interview.id, startsAt: AT },
  ),
  "interview_invitation.expired": entry(
    "Interviews",
    "An invitation lapsed without a booking.",
    "When its time to answer ran out.",
    { ...invitation, reason: "expired" },
  ),
  "interview_invitation.times_needed": entry(
    "Interviews",
    "The team must offer other times.",
    "When the candidate says none suits (`candidate_note`) or no time is left to offer (`no_slots`). What the candidate wrote is not sent.",
    { ...invitation, reason: "candidate_note" },
  ),
  "automation.paused": entry(
    "Automations",
    "An automation is held back after repeated failures.",
    "When its failure limit is reached and it is paused (`repeated_failures`) or waits out a cooldown (`circuit_open`). Pausing by hand sends nothing.",
    { workflowId: "0c0f3b52-1c43-4b0a-9a57-6a3a0a1f0010", runId: "0c0f3b52-1c43-4b0a-9a57-6a3a0a1f0011", errorCode: "repeated_failures" },
  ),
  "automation.run_failed": entry(
    "Automations",
    "A run of an automation failed.",
    "When a run ends as failed or is given up after its retries.",
    { workflowId: "0c0f3b52-1c43-4b0a-9a57-6a3a0a1f0010", runId: "0c0f3b52-1c43-4b0a-9a57-6a3a0a1f0011", errorCode: "failed" },
  ),
  "candidate.merged": entry(
    "Candidates",
    "Two candidate records became one.",
    "When duplicates are merged. `mergedCandidateId` no longer exists on its own.",
    { candidate: { id: CANDIDATE_ID }, mergedCandidateId: "0c0f3b52-1c43-4b0a-9a57-6a3a0a1f0012" },
  ),
  "candidate.message_received": entry(
    "Candidates",
    "The candidate sent a message.",
    "When a new message of theirs arrives by mailbox, email provider or portal. Automatic replies are not sent. The text is not included.",
    { candidate: { id: CANDIDATE_ID }, application: { id: APPLICATION_ID }, threadId: "0c0f3b52-1c43-4b0a-9a57-6a3a0a1f0013", messageId: "0c0f3b52-1c43-4b0a-9a57-6a3a0a1f0014" },
  ),
  "candidate.request_created": entry(
    "Offers",
    "The candidate asked something about an offer.",
    "When they ask for more time or about its terms in the portal. What they wrote is not included.",
    { requestId: "0c0f3b52-1c43-4b0a-9a57-6a3a0a1f0015", kind: "deadline_extension", applicationId: APPLICATION_ID, offerId: "0c0f3b52-1c43-4b0a-9a57-6a3a0a1f0016" },
  ),
  "candidate.request_decided": entry(
    "Offers",
    "The team answered a candidate's request about an offer.",
    "When it is answered. The answer is not included.",
    { requestId: "0c0f3b52-1c43-4b0a-9a57-6a3a0a1f0015", kind: "deadline_extension", applicationId: APPLICATION_ID, offerId: "0c0f3b52-1c43-4b0a-9a57-6a3a0a1f0016" },
  ),
  "candidate.resume_updated": entry(
    "Candidates",
    "The candidate replaced their resume.",
    "When they upload a new one in the portal. Ids only.",
    { candidateId: CANDIDATE_ID, fileId: "0c0f3b52-1c43-4b0a-9a57-6a3a0a1f0017" },
  ),
  "candidate.talent_consent_changed": entry(
    "Candidates",
    "The candidate joined or left the talent pool.",
    "When they give or withdraw consent to be kept.",
    { candidateId: CANDIDATE_ID, granted: true, expiresAt: AT },
  ),
  "document_request.completed": entry(
    "Documents",
    "Every requested document was accepted.",
    "When the last open item of a request is accepted or waived.",
    { application: { id: APPLICATION_ID }, candidate: { id: CANDIDATE_ID }, packageId: "0c0f3b52-1c43-4b0a-9a57-6a3a0a1f0018" },
  ),
  "email.delivery_failed": entry(
    "Email",
    "An email could not be delivered.",
    "When sending gives up, or it bounces or is marked as spam. Once until mail to the same candidate gets through again (and at least a day apart); all other mail counts as one. No address.",
    { outboxId: "0c0f3b52-1c43-4b0a-9a57-6a3a0a1f0019", kind: "stage_change", problem: "bounced", candidateId: CANDIDATE_ID, applicationId: APPLICATION_ID },
  ),
  "feedback.requested": entry(
    "Interviews",
    "Somebody was asked for feedback on an application.",
    "When the request is made. The note is not included.",
    { application: { id: APPLICATION_ID }, candidate: { id: CANDIDATE_ID }, reviewerIds: [USER_ID], dueAt: AT },
  ),
  "import.completed": entry(
    "Imports",
    "An import finished.",
    "When its last record is processed. Counts and ids only.",
    { runId: "0c0f3b52-1c43-4b0a-9a57-6a3a0a1f001a", source: "greenhouse", created: 10, linked: 2, skipped: 1, failed: 0, jobIds: [JOB_ID] },
  ),
  "import.undone": entry(
    "Imports",
    "An import was undone.",
    "When the undo finishes.",
    { runId: "0c0f3b52-1c43-4b0a-9a57-6a3a0a1f001a", source: "greenhouse", removed: 10, kept: 1 },
  ),
  "integration.state_changed": entry(
    "Integrations",
    "A connected service stopped working, or works again.",
    "Once when the team is told about a breakage, and once when it recovers.",
    { integration: "slack", from: "connected", to: "needs_reconnect", reason: "auth" },
  ),
  "job.approval_decided": entry(
    "Jobs",
    "A job was approved or sent back.",
    "When the approver decides. The comment is not included.",
    { job: { id: JOB_ID }, decision: "approved" },
  ),
  "offer.approval_decided": entry(
    "Offers",
    "An offer was approved or sent back.",
    "When the approver decides. The comment and terms are not included.",
    { offer: { id: "0c0f3b52-1c43-4b0a-9a57-6a3a0a1f0016" }, decision: "approved" },
  ),
  "task.due": entry(
    "Tasks",
    "A task or follow-up fell due.",
    "Once for each task and day, when its owner is reminded or a candidate's reply wakes a follow-up.",
    { task: { id: "0c0f3b52-1c43-4b0a-9a57-6a3a0a1f001b", kind: "follow_up", ownerId: USER_ID, dueDate: "2027-03-01" }, candidate: { id: CANDIDATE_ID }, application: { id: APPLICATION_ID } },
  ),
  "offer.created": entry("Offers", "An offer was drafted.", "When the draft is saved.", {
    ...offerData,
    offer: { ...offer, status: "draft" },
  }),
  "offer.sent": entry("Offers", "An offer reached the candidate.", "When it is sent.", offerData),
  "offer.accepted": entry(
    "Offers",
    "The candidate accepted the offer.",
    "When the acceptance is recorded. `application.hired` follows.",
    { ...offerData, offer: { ...offer, status: "accepted" } },
  ),
  "offer.declined": entry(
    "Offers",
    "The candidate declined the offer.",
    "When the decline is recorded.",
    { ...offerData, offer: { ...offer, status: "declined" } },
  ),
  "offer.withdrawn": entry(
    "Offers",
    "An offer was withdrawn.",
    "By hand, or because its application was closed.",
    { ...offerData, offer: { ...offer, status: "withdrawn" }, reason: "manual" },
  ),
  "offer.expired": entry(
    "Offers",
    "An offer expired.",
    "When the respond-by date passes without an answer.",
    { ...offerData, offer: { ...offer, status: "expired" } },
  ),
  "scorecard.submitted": entry(
    "Feedback",
    "Interview feedback was submitted or changed.",
    "When a reviewer submits or updates a scorecard.",
    {
      scorecard: {
        id: "0c0f3b52-1c43-4b0a-9a57-6a3a0a1f000b",
        applicationId: APPLICATION_ID,
        candidateId: CANDIDATE_ID,
        reviewerId: USER_ID,
      },
      candidate: { id: CANDIDATE_ID },
      application: { id: APPLICATION_ID },
      job: { id: JOB_ID },
      resubmitted: false,
    },
  ),
  "task.created": entry(
    "Tasks",
    "A task was created.",
    "Within a few minutes of its creation.",
    { task },
  ),
  "task.updated": entry("Tasks", "A task changed.", "Within a few minutes of the change.", { task }),
  "task.completed": entry("Tasks", "A task was marked as done.", "When it is completed.", {
    task: { ...task, status: "completed" },
  }),
  "task.deleted": entry("Tasks", "A task was deleted.", "Within a few minutes of the deletion.", {
    task,
  }),
  "document.signature_sent": entry(
    "Documents",
    "A document was sent for signature.",
    "When the signature request is created.",
    { ...signature, status: "pending" },
  ),
  "document.signature_changed": entry(
    "Documents",
    "A signature request progressed.",
    "When a signer views, signs or declines.",
    { ...signature, status: "signed" },
  ),
  "document.signature_voided": entry(
    "Documents",
    "A signature request was voided.",
    "When the team cancels it.",
    { ...signature, status: "unsigned", reason: "Sent to the wrong person." },
  ),
  "job.published": entry("Jobs", "A job went live.", "When it is published or reopened.", {
    job,
    previousStatus: "draft",
  }),
  "job.updated": entry(
    "Jobs",
    "A job changed.",
    "When its content is edited, it goes back to draft, or it is restored from the trash.",
    { job, change: "edited" },
  ),
  "job.closed": entry("Jobs", "A job was closed.", "When it is closed or moved to the trash.", {
    job: { ...job, status: "closed" },
    previousStatus: "open",
    reason: "filled",
  }),
  "evaluation.completed": entry(
    "Evaluations",
    "An AI evaluation finished.",
    "After each evaluation. The score is null when there is too little information.",
    {
      application: { id: APPLICATION_ID, jobId: JOB_ID },
      candidate: { id: CANDIDATE_ID },
      evaluation: {
        id: "0c0f3b52-1c43-4b0a-9a57-6a3a0a1f000c",
        score: 82,
        evidenceCoverage: 64,
        evidenceCoverageBasis: "criteria_weight",
        recommendation: "yes",
      },
    },
  ),
  "evaluation.reviewed": entry(
    "Evaluations",
    "A person confirmed or changed one verdict.",
    "On each review. Ids, the criterion key and the action only.",
    {
      application: { id: APPLICATION_ID },
      candidate: { id: CANDIDATE_ID },
      job: { id: JOB_ID },
      evaluation: { id: "0c0f3b52-1c43-4b0a-9a57-6a3a0a1f000c" },
      criterionKey: "experience",
      action: "confirm",
    },
  ),
  "evaluation_run.completed": entry(
    "Evaluations",
    "A re-evaluation run of a job finished.",
    "Once, when the last application of the run is done.",
    { job: { id: JOB_ID }, runId: "0c0f3b52-1c43-4b0a-9a57-6a3a0a1f000d", total: 12, failed: 0, fellBack: 0 },
  ),
  "criteria.published": entry(
    "Evaluations",
    "A new version of a job's scoring criteria was published.",
    "On publishing. Ids and the version only.",
    {
      job: { id: JOB_ID },
      rubric: { id: "0c0f3b52-1c43-4b0a-9a57-6a3a0a1f000e", version: 2 },
      actorId: USER_ID,
    },
  ),
  "webhook.received": entry(
    "Integrations",
    "Harly accepted a payload on an inbound webhook of an automation.",
    "Within a few minutes of receiving it.",
    {
      eventId: "0c0f3b52-1c43-4b0a-9a57-6a3a0a1f000f",
      endpointId: "0c0f3b52-1c43-4b0a-9a57-6a3a0a1f0010",
      externalEventId: "external-123",
      payload: { note: "Whatever the sender posted." },
    },
  ),
};

export function isCatalogEvent(value: string): value is WebhookEvent {
  return Object.hasOwn(WEBHOOK_CATALOG, value);
}

/** The exact envelope a receiver gets, with example values. */
export function sampleEnvelope(event: WebhookEvent): Record<string, unknown> {
  const eventId = "0c0f3b52-1c43-4b0a-9a57-6a3a0a1fffff";
  return buildWebhookEnvelope({
    event,
    workspaceId: "org_example",
    data: { ...WEBHOOK_CATALOG[event].data, eventId },
    eventId,
    eventVersion: EVENT_REGISTRY[event].eventVersion,
    schemaVersion: EVENT_REGISTRY[event].schemaVersion,
    occurredAt: AT,
  });
}

export function webhookCatalog() {
  return WEBHOOK_EVENTS.map((name) => ({
    name,
    group: WEBHOOK_CATALOG[name].group,
    version: EVENT_REGISTRY[name].eventVersion,
    meaning: WEBHOOK_CATALOG[name].meaning,
    sentWhen: WEBHOOK_CATALOG[name].sentWhen,
    example: sampleEnvelope(name),
  }));
}

/** The generated documentation page. */
export function catalogMarkdown(): string {
  const sections = CATALOG_GROUPS.map((group) => {
    const events = webhookCatalog().filter((event) => event.group === group);
    const rows = events.map((e) => `| \`${e.name}\` | ${e.meaning} | ${e.sentWhen} |`);
    const examples = events.map(
      (e) =>
        `<Accordion title="${e.name}">\n\n\`\`\`json\n${JSON.stringify(e.example, null, 2)}\n\`\`\`\n\n</Accordion>`,
    );
    return `## ${group}\n\n| Event | Meaning | Sent |\n| --- | --- | --- |\n${rows.join("\n")}\n\n<AccordionGroup>\n\n${examples.join("\n\n")}\n\n</AccordionGroup>`;
  });
  return `---
title: "Webhook events"
description: "Every webhook event Harly can send, what it means, when it is sent and an example delivery."
---

{/* Generated from apps/web/src/server/webhooks/catalog.ts. Do not edit by hand:
    run \`UPDATE_WEBHOOK_DOCS=1 pnpm --filter web exec vitest run src/server/webhooks/catalog.test.ts\`. */}

A delivery is only sent to endpoints that selected its event. Events added in a
later release are never added to existing endpoints. All examples use made-up
data. See [Webhooks](/developers/webhooks) for signatures, retries and replays.

The same list is available from \`GET /api/v1/webhooks/events\`.

${sections.join("\n\n")}

## Not offered

| Event | Why |
| --- | --- |
| \`hiring_decision.recorded\` | A recorded outcome can name a rejection the candidate has not been told about. |
| \`interview_invitation.revoked\` | The reason an invitation was withdrawn can name the same. |
| \`candidate.note_added\` | Team notes are the team's own work. Automations can start on it. |
| \`bulk_operation.finished\` | Progress of an action inside Harly; each record it changes sends its own event. |
| \`webhook_endpoint.paused\` | It is about your endpoints; the team is told in Harly. |

Some events are delivered by a background job and can arrive a few minutes after
the fact: a completed document request, a candidate message and task events.
`;
}
