/**
 * Golden record of what the outbox delivers, for every kind and variant: what
 * reaches the provider, what the row ends as, who is alerted and what lands in
 * the conversation. Recorded on the 0.6.4 code; a change here means queued rows
 * are no longer delivered the same way.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { asc, eq, inArray } from "drizzle-orm";
import { renderToReadableStream } from "react-dom/server";

import {
  activityEvents,
  applications,
  candidates,
  db,
  defaultStageRows,
  documentAssociations,
  documents,
  emailOutbox,
  emailSuppressions,
  emailTemplates,
  interviewInvitations,
  interviews,
  jobStages,
  jobs,
  member,
  offers,
  organization,
  user,
  workspaceSettings,
} from "@harly/db";
import { DeliveryOutcomeUnknownError, renderEmailText } from "@harly/emails";

import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

const mocks = vi.hoisted(() => ({
  send: vi.fn(),
  alert: vi.fn(),
  conversation: vi.fn(),
  publishOfferEvents: vi.fn(),
  storageRead: vi.fn(),
}));

vi.mock("@/lib/email", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/email")>()),
  sendWorkspaceEmail: mocks.send,
}));
vi.mock("@/server/notify/inbox", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/notify/inbox")>()),
  notifyEmailDeliveryProblem: mocks.alert,
}));
vi.mock("@/lib/mail/canonical", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/mail/canonical")>()),
  insertCanonicalMessage: mocks.conversation,
}));
vi.mock("@/features/offers/events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/offers/events")>()),
  publishOfferEvents: mocks.publishOfferEvents,
}));
vi.mock("@/lib/storage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/storage")>();
  return { ...actual, storage: { ...actual.storage, read: mocks.storageRead } };
});
// Both depend on what else the database holds; their arguments are still recorded.
vi.mock("@/lib/email/reply-to", () => ({
  resolveCandidateReplyTo: async (input: { applicationId?: string | null; candidateId?: string | null }) =>
    `reply+${input.applicationId ?? "none"}.${input.candidateId ?? "none"}@replies.example.test`,
}));
vi.mock("@/lib/public-urls", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/public-urls")>()),
  getPublicBoardLinks: async (slug: string, origin: string) => ({ boardUrl: `${origin}/board/${slug}` }),
}));

import { encryptSecret } from "@/lib/crypto";

import { enqueueEmailOutbox, processEmailOutbox } from "./outbox-processor";

const id = (n: number) => `0a0a0a0a-0000-4000-8000-${String(n).padStart(12, "0")}`;
const WS = "golden-outbox-ws";
const USER = "golden-outbox-user";
const OWNER = "golden-outbox-owner";
const JOB = id(1);
const CANDIDATE = id(2);
const APPLICATION = id(3);
const OFFER = id(4);
const INTERVIEW = id(5);
const ROW = id(6);
const TEMPLATE_REJECTION_PICKED = id(7);
const DOCUMENT = id(8);
const INVITATION = id(9);
const EMAIL = "golden.candidate@example.test";
const SAMPLE = "golden@sample.invalid";
const WHEN = "2031-03-04T15:30:00.000Z";
const NOW = new Date("2031-03-01T09:00:00.000Z");

let stageId = "";
let otherStageId = "";

const rejected = () => db.update(applications).set({ status: "rejected" }).where(eq(applications.id, APPLICATION));
const offerSent = () => db.update(offers).set({ status: "sent" }).where(eq(offers.id, OFFER));
const template = (type: "offer" | "rejection" | "interview_invite" | "stage_change") => () =>
  db.insert(emailTemplates).values({
    workspaceId: WS,
    name: `Golden ${type}`,
    type,
    isActive: true,
    subject: `${type} for {{candidate_full_name}} / {{job_title}} {{stage_name}}{{interview_date}}{{offer_salary}}`,
    body: `<p>Hi {{candidate_first_name}} at {{company_name}} {{portal_link}}{{offer_url}}{{meeting_link}} {{sender_name}} {{interview_time}}</p><script>x()</script>`,
  });
const suppressed = (email: string, reason: "bounce" | "unsubscribe") => () =>
  db.insert(emailSuppressions).values({ workspaceId: WS, email, reason });
const interviewState = (set: Partial<typeof interviews.$inferInsert>) => () =>
  db.update(interviews).set(set).where(eq(interviews.id, INTERVIEW));
const withAttachment = async () => {
  await db.insert(documents).values({
    id: DOCUMENT,
    workspaceId: WS,
    name: "Letter.pdf",
    originalName: "Letter.pdf",
    mimeType: "application/pdf",
    sizeBytes: 4,
    checksum: "golden",
    storageKey: `${WS}/letter.pdf`,
  });
  await db.insert(documentAssociations).values({
    workspaceId: WS,
    documentId: DOCUMENT,
    targetType: "offer",
    targetId: OFFER,
  });
};

const pipeline = {
  candidateEmail: EMAIL,
  candidateName: "Golden Candidate",
  applicationId: APPLICATION,
  jobTitle: "Golden Engineer",
  stageName: "Interview",
  workspaceName: "Golden Co",
};
const interview = {
  candidateEmail: EMAIL,
  candidateName: "Golden Van Candidate",
  companyName: "Golden Co",
  jobTitle: "Golden Engineer",
  interviewType: "Screening call",
  interviewTypeId: "screening",
  modeId: "video",
  mode: "Video",
  scheduledAt: WHEN,
  timeZone: "Europe/Madrid",
  location: "https://meet.example.test/golden",
  durationMins: 45,
  candidateMessage: "Bring a portfolio.",
  interviewerName: "Ivy Interviewer",
  replyTo: "team@example.test",
  interviewId: INTERVIEW,
  revision: 1_930_000_000_000,
};
const interviewer = {
  recipientEmail: "golden.teammate@example.test",
  recipientName: "Ivy",
  recipientRole: "interviewer",
  action: "scheduled",
  candidateName: "Golden Candidate",
  companyName: "Golden Co",
  jobTitle: "Golden Engineer",
  interviewTypeId: "technical",
  modeId: "onsite",
  scheduledAt: WHEN,
  timeZone: "America/Bogota",
  location: "Room 1",
  durationMins: 60,
  notes: "Ask about queues.",
  panel: ["Ivy", "Rae"],
  candidateUrl: "https://ats.example.test/dashboard/candidates/x",
  interviewId: INTERVIEW,
  revision: 1_930_000_000_000,
};
const received = {
  candidateEmail: EMAIL,
  candidateFirstName: "Golden",
  candidateName: "Golden Candidate",
  jobTitle: "Golden Engineer",
  workspaceName: "Golden Co",
  workspaceSlug: "golden-co",
  applicationId: APPLICATION,
  portalEnabled: true,
};
const signature = () => ({
  token: encryptSecret("golden-sign-token"),
  recipientEmail: "golden.signer@example.test",
  recipientName: "Sam Signer",
  documentName: "Contract.pdf",
  subject: "Please sign the contract",
  message: "Thank you.",
  expiresAt: "2031-04-01T00:00:00.000Z",
  senderName: "Rae Recruiter",
  signerOrder: 1,
  signerCount: 2,
});
const composed = {
  candidateEmail: EMAIL,
  candidateId: CANDIDATE,
  subject: "Golden news",
  bodyHtml: '<p>Hello <a href="https://example.test">there</a></p><script>x()</script>',
};

const invitationRow = (set: Partial<typeof interviewInvitations.$inferInsert> = {}) => () =>
  db.insert(interviewInvitations).values({
    id: INVITATION,
    workspaceId: WS,
    applicationId: APPLICATION,
    candidateId: CANDIDATE,
    jobId: JOB,
    rules: { v: 1, type: "technical", mode: "video", durationMins: 45, groups: [{ mode: "all", userIds: [USER] }] },
    expiresAt: new Date("2031-03-15T12:00:00.000Z"),
    ...set,
  });
const invitation = {
  invitationId: INVITATION,
  tokenVersion: 1,
  candidateEmail: EMAIL,
  candidateName: "Golden Van Candidate",
  companyName: "Golden Co",
  jobTitle: "Golden Engineer",
  interviewName: "Systems round",
  interviewTypeId: "technical",
  modeId: "video",
  durationMins: 45,
  candidateMessage: "Bring a portfolio.",
  replyTo: "team@example.test",
};
const linked = (link: string) => interviewState({ meetLink: link });
const timesNeeded = {
  recipientUserId: USER,
  recipientEmail: "golden.teammate@example.test",
  recipientName: "Rae",
  noticeKey: "golden-notice",
  invitationId: INVITATION,
  reason: "candidate_note",
  candidateName: "Golden Candidate",
  companyName: "Golden Co",
  jobTitle: "Golden Engineer",
  candidateUrl: "https://ats.example.test/dashboard/candidates/x",
};

type Case = {
  name: string;
  kind: string;
  payload: () => Record<string, unknown>;
  setup?: () => unknown;
  actor?: boolean;
  /** Also record a refused send on the last attempt and a sender that throws. */
  failures?: boolean;
};

const c = (
  name: string,
  kind: string,
  payload: Record<string, unknown> | (() => Record<string, unknown>),
  extra: Omit<Case, "name" | "kind" | "payload"> = {},
): Case => ({ name, kind, payload: typeof payload === "function" ? payload : () => payload, ...extra });

const CASES: Case[] = [
  c("offer built-in with attachment", "offer.extended", { offerId: OFFER }, { setup: withAttachment, actor: true, failures: true }),
  c("offer custom template es", "offer.extended", { offerId: OFFER, recipientLocale: "es" }, { setup: template("offer") }),
  c("offer already sent", "offer.extended", { offerId: OFFER }, { setup: offerSent }),
  c("offer terms changed", "offer.extended", { offerId: OFFER, terms: { title: "Old", salaryAmount: 1, currency: "EUR", salaryPeriod: "annual", equity: null, startDate: null, expiresAt: null, notes: null } }),
  c("offer application closed", "offer.extended", { offerId: OFFER }, { setup: rejected }),
  c("offer missing", "offer.extended", { offerId: id(999) }),
  c("offer no id", "offer.extended", {}),
  c("offer suppressed", "offer.extended", { offerId: OFFER }, { setup: suppressed(EMAIL, "bounce") }),
  c("offer sample recipient", "offer.extended", { offerId: OFFER }, { setup: () => db.update(candidates).set({ email: SAMPLE }).where(eq(candidates.id, CANDIDATE)) }),

  c("received candidate portal", "application.received.candidate", received, { failures: true }),
  c("received candidate plain fr", "application.received.candidate", { ...received, portalEnabled: false, workspaceSlug: undefined, recipientLocale: "fr" }),
  c("received candidate no email", "application.received.candidate", {}),
  c("received candidate gone", "application.received.candidate", { ...received, candidateEmail: "nobody@example.test" }),
  c("received candidate suppressed", "application.received.candidate", received, { setup: suppressed(EMAIL, "bounce") }),
  c("received candidate unsubscribed still sends", "application.received.candidate", received, { setup: suppressed(EMAIL, "unsubscribe") }),
  c("received recruiter", "application.received.recruiter", { ...received, ownerEmail: "owner@example.test", candidateId: CANDIDATE }, { failures: true }),
  c("received recruiter legacy link", "application.received.recruiter", { ...received, ownerEmail: "owner@example.test" }),
  c("received recruiter no owner", "application.received.recruiter", received),
  c("received recruiter candidate gone", "application.received.recruiter", { ...received, ownerEmail: "owner@example.test", candidateEmail: "nobody@example.test" }),

  c("stage built-in", "pipeline.stage", () => ({ ...pipeline, type: "stage", stageId }), { actor: true, failures: true }),
  c("stage built-in es legacy without stage id", "pipeline.stage", { ...pipeline, type: "stage", recipientLocale: "es" }),
  c("stage custom template", "pipeline.stage", () => ({ ...pipeline, type: "stage", stageId }), { setup: template("stage_change"), actor: true }),
  c("stage status hidden", "pipeline.stage", () => ({ ...pipeline, type: "stage", stageId }), {
    setup: () => db.update(workspaceSettings).set({ portalShowApplicationStatus: false }).where(eq(workspaceSettings.organizationId, WS)),
  }),
  c("stage moved on", "pipeline.stage", () => ({ ...pipeline, type: "stage", stageId: otherStageId })),
  c("stage no application id", "pipeline.stage", { ...pipeline, applicationId: undefined }),
  c("stage no email", "pipeline.stage", {}),
  c("stage candidate gone", "pipeline.stage", { ...pipeline, type: "stage", candidateEmail: "nobody@example.test" }),
  c("rejected built-in", "pipeline.rejected", { ...pipeline, type: "rejected", templateId: null }, { setup: async () => { await rejected(); await template("rejection")(); }, failures: true }),
  c("rejected active template", "pipeline.rejected", { ...pipeline, type: "rejected" }, { setup: async () => { await rejected(); await template("rejection")(); }, actor: true }),
  c("rejected picked template", "pipeline.rejected", { ...pipeline, type: "rejected", templateId: TEMPLATE_REJECTION_PICKED }, {
    setup: async () => {
      await rejected();
      await db.insert(emailTemplates).values({ id: TEMPLATE_REJECTION_PICKED, workspaceId: WS, name: "Picked", type: "rejection", subject: "Picked {{job_title}}", body: "<p>Picked {{candidate_first_name}}</p>" });
    },
  }),
  c("rejected undone", "pipeline.rejected", { ...pipeline, type: "rejected" }),
  c("rejected suppressed", "pipeline.rejected", { ...pipeline, type: "rejected" }, { setup: suppressed(EMAIL, "bounce") }),

  c("interview scheduled", "interview.scheduled", interview, { actor: true, failures: true }),
  c("interview scheduled custom template", "interview.scheduled", interview, { setup: template("interview_invite") }),
  c("interview scheduled legacy payload", "interview.scheduled", { candidateEmail: EMAIL, companyName: "Golden Co", jobTitle: "Golden Engineer", scheduledAt: WHEN, notes: "internal" }),
  c("interview rescheduled", "interview.rescheduled", { ...interview, recipientLocale: "de" }, { failures: true }),
  c("interview reminder", "interview.reminder", interview, { failures: true }),
  c("interview canceled", "interview.canceled", interview, { setup: interviewState({ status: "canceled" }), failures: true }),
  c("interview canceled closed application", "interview.canceled", interview, { setup: rejected }),
  c("interview no longer scheduled", "interview.scheduled", interview, { setup: interviewState({ status: "canceled" }) }),
  c("interview moved", "interview.rescheduled", { ...interview, revision: 1 }, { setup: interviewState({ scheduledAt: new Date("2031-03-09T10:00:00.000Z") }) }),
  c("interview reminder application closed", "interview.reminder", interview, { setup: rejected }),
  c("interview missing context", "interview.scheduled", { candidateEmail: EMAIL }),
  c("interview candidate gone", "interview.scheduled", { ...interview, candidateEmail: "nobody@example.test" }),
  c("interview bad date", "interview.scheduled", { ...interview, scheduledAt: "soon" }),

  c("interviewer scheduled es", "interview.interviewer", interviewer, {
    setup: () => db.update(user).set({ preferredEmailLocale: "es" }).where(eq(user.id, USER)),
    actor: true,
    failures: true,
  }),
  c("interviewer canceled", "interview.interviewer", { ...interviewer, action: "canceled" }),
  c("interviewer rescheduled", "interview.interviewer", { ...interviewer, action: "rescheduled" }),
  c("interviewer reminder", "interview.interviewer", { ...interviewer, action: "reminder" }),
  c("interviewer feedback due", "interview.interviewer", { ...interviewer, action: "feedback_due" }),
  c("interviewer stale", "interview.interviewer", interviewer, { setup: interviewState({ status: "canceled" }) }),
  c("interviewer reminder closed", "interview.interviewer", { ...interviewer, action: "reminder" }, { setup: rejected }),
  c("interviewer missing context", "interview.interviewer", { recipientEmail: "golden.teammate@example.test" }),
  c("interviewer bad date", "interview.interviewer", { ...interviewer, scheduledAt: undefined }),

  c("offer withdrawn", "offer.withdrawn", { candidateEmail: EMAIL, candidateName: "Golden Candidate", companyName: "Golden Co", jobTitle: "Golden Engineer" }, { actor: true, failures: true }),
  c("offer withdrawn incomplete", "offer.withdrawn", { candidateEmail: EMAIL }),
  c("offer withdrawn candidate gone", "offer.withdrawn", { candidateEmail: "nobody@example.test", companyName: "Golden Co", jobTitle: "Golden Engineer" }),
  c("offer reminder", "offer.reminder", { offerId: OFFER }, { setup: offerSent, actor: true, failures: true }),
  c("offer deadline extended pt-BR", "offer.reminder", { offerId: OFFER, variant: "deadlineExtended", recipientLocale: "pt-BR" }, { setup: offerSent }),
  c("offer reminder decided", "offer.reminder", { offerId: OFFER }),
  c("offer reminder no id", "offer.reminder", {}),
  c("offer reminder suppressed", "offer.reminder", { offerId: OFFER }, { setup: async () => { await offerSent(); await suppressed(EMAIL, "bounce")(); } }),

  c("signature invitation", "native.signature.invitation", signature, { actor: true, failures: true }),
  c("signature invitation reminder", "native.signature.invitation", () => ({ ...signature(), reminder: true })),
  c("signature invitation minimal", "native.signature.invitation", () => ({ token: encryptSecret("t"), recipientEmail: "golden.signer@example.test", documentName: "Contract.pdf" })),
  c("signature invitation invalid", "native.signature.invitation", {}),
  c("signature notice with token and attachments", "native.signature.notice", () => ({
    event: "completed",
    audience: "signer",
    recipientEmail: "golden.signer@example.test",
    recipientName: "Sam Signer",
    documentName: "Contract.pdf",
    token: encryptSecret("golden-sign-token"),
    attachments: [
      { key: "ok", filename: "signed.pdf", contentType: "application/pdf" },
      { key: "missing", filename: "certificate.pdf", contentType: "application/pdf" },
    ],
  }), { failures: true }),
  c("signature notice document link", "native.signature.notice", { event: "completed", audience: "sender", recipientEmail: "owner@example.test", documentName: "Contract.pdf", documentUrl: "/dashboard/documents/x" }),
  c("signature notice invalid", "native.signature.notice", {}),
  c("signature otp", "native.signature.otp", () => ({ code: encryptSecret("123456"), recipientEmail: "golden.signer@example.test", recipientName: "Sam" }), { failures: true }),
  c("signature otp invalid", "native.signature.otp", {}),

  c("report", "report.scheduled", { to: "owner@example.test", subject: "Weekly report", bodyHtml: "<p>Numbers</p>", companyName: "Golden Co" }, { failures: true }),
  c("report incomplete", "report.scheduled", { to: "owner@example.test" }),
  c("automation", "automation.email", { to: EMAIL, subject: "Golden news", bodyHtml: composed.bodyHtml, candidateId: CANDIDATE, companyName: "Golden Co" }, { actor: true, failures: true }),
  c("automation external recipient it", "automation.email", { to: "outside@example.test", subject: "News", bodyHtml: "<p>x</p>", recipientLocale: "nl-NL" }),
  c("automation unsubscribed", "automation.email", { to: EMAIL, subject: "s", bodyHtml: "<p>x</p>" }, { setup: suppressed(EMAIL, "unsubscribe") }),
  c("automation incomplete", "automation.email", {}),
  c("automation candidate gone", "automation.email", { to: EMAIL, subject: "s", bodyHtml: "<p>x</p>", candidateId: id(999) }),
  c("bulk", "candidate.bulk", { ...composed, applicationId: APPLICATION }, { actor: true, failures: true }),
  c("bulk incomplete", "candidate.bulk", {}),
  c("bulk candidate gone", "candidate.bulk", { ...composed, candidateId: id(999) }),
  c("bulk unsubscribed", "candidate.bulk", composed, { setup: suppressed(EMAIL, "unsubscribe") }),
  c("privacy request", "privacy.request.received", { candidateEmail: EMAIL, candidateName: "Golden Candidate" }, { actor: true, failures: true }),
  c("privacy request incomplete", "privacy.request.received", {}),
  c("privacy request candidate gone", "privacy.request.received", { candidateEmail: "nobody@example.test" }),
  c("privacy request sample", "privacy.request.received", { candidateEmail: SAMPLE }),
  c("invitation", "interview.invitation", invitation, { setup: invitationRow(), actor: true, failures: true }),
  c("invitation reminder", "interview.invitation", { ...invitation, reminder: true }, { setup: invitationRow() }),
  c("invitation reminder es", "interview.invitation", { ...invitation, reminder: true, recipientLocale: "es" }, { setup: invitationRow() }),
  c("invitation reminder answered", "interview.invitation", { ...invitation, reminder: true }, { setup: invitationRow({ noteAt: NOW }) }),
  c("invitation revoked", "interview.invitation", invitation, { setup: invitationRow({ status: "revoked" }) }),

  c("interview link ready", "interview.link.ready", interview, { setup: linked(interview.location), failures: true }),
  c("interview link ready de", "interview.link.ready", { ...interview, recipientLocale: "de" }, { setup: linked(interview.location) }),
  c("interview link ready changed", "interview.link.ready", interview, { setup: linked("https://meet.example.test/other") }),
  c("interview link ready application closed", "interview.link.ready", interview, { setup: async () => { await linked(interview.location)(); await rejected(); } }),

  c("times needed", "interview.times.needed", timesNeeded, { setup: invitationRow(), failures: true }),
  c("times needed no slots fr", "interview.times.needed", { ...timesNeeded, reason: "no_slots" }, {
    setup: async () => {
      await invitationRow()();
      await db.update(user).set({ preferredEmailLocale: "fr" }).where(eq(user.id, USER));
    },
  }),
  c("times needed invitation revoked", "interview.times.needed", timesNeeded, { setup: invitationRow({ status: "revoked" }) }),
  c("unknown kind", "newsletter.weekly", { to: "owner@example.test" }),
];

async function html(react: React.ReactElement) {
  const stream = await renderToReadableStream(react);
  await stream.allReady;
  return new Response(stream).text();
}

/** Ciphertext and calendar bytes are turned into what a reader would see. */
function readable(value: unknown) {
  return Buffer.isBuffer(value) ? value.toString("utf8") : value;
}

async function seed() {
  await cleanup();
  await db.insert(organization).values({ id: WS, name: "Golden Co", slug: "golden-co", createdAt: NOW });
  await db.insert(workspaceSettings).values({ organizationId: WS, primaryColor: "#123456" });
  await db.insert(user).values({ id: USER, name: "Rae Recruiter", email: "golden.teammate@example.test", createdAt: NOW, updatedAt: NOW });
  await db.insert(user).values({ id: OWNER, name: "Olive Owner", email: "owner@example.test", createdAt: NOW, updatedAt: NOW });
  // Team email only leaves for someone who is still a member with access.
  await db.insert(member).values(
    [USER, OWNER].map((userId) => ({ id: `member-${userId}`, organizationId: WS, userId, role: "recruiter", createdAt: NOW })),
  );
  await db.insert(jobs).values({
    id: JOB, workspaceId: WS, title: "Golden Engineer", slug: "golden-engineer", employmentType: "full_time",
    workplaceType: "remote", description: "Synthetic", status: "open", publishedAt: NOW, createdById: USER,
  });
  const stages = await db.insert(jobStages).values(defaultStageRows({ workspaceId: WS, jobId: JOB })).returning();
  stageId = stages.find((stage) => stage.name === "Interview")!.id;
  otherStageId = stages.find((stage) => stage.name !== "Interview")!.id;
}

/** Candidate, application, offer and interview are rebuilt for every case. */
async function reset() {
  await db.delete(emailOutbox).where(eq(emailOutbox.workspaceId, WS));
  await db.delete(emailSuppressions).where(eq(emailSuppressions.workspaceId, WS));
  await db.delete(emailTemplates).where(eq(emailTemplates.workspaceId, WS));
  await db.delete(documents).where(eq(documents.workspaceId, WS));
  await db.delete(activityEvents).where(eq(activityEvents.workspaceId, WS));
  await db.delete(candidates).where(eq(candidates.workspaceId, WS));
  await db.update(user).set({ preferredEmailLocale: null }).where(eq(user.id, USER));
  await db.update(workspaceSettings).set({ portalShowApplicationStatus: true }).where(eq(workspaceSettings.organizationId, WS));
  await db.insert(candidates).values({ id: CANDIDATE, workspaceId: WS, firstName: "Golden", lastName: "Candidate", email: EMAIL });
  await db.insert(applications).values({ id: APPLICATION, workspaceId: WS, candidateId: CANDIDATE, jobId: JOB, currentStageId: stageId, status: "active" });
  await db.insert(offers).values({
    id: OFFER, workspaceId: WS, applicationId: APPLICATION, candidateId: CANDIDATE, jobId: JOB, status: "draft",
    title: "Staff Engineer", salaryAmount: 120000, currency: "EUR", salaryPeriod: "annual", equity: "0.1%",
    startDate: new Date("2031-05-01T12:00:00.000Z"), expiresAt: new Date("2031-03-20T12:00:00.000Z"), createdById: USER,
  });
  await db.insert(interviews).values({
    id: INTERVIEW, workspaceId: WS, applicationId: APPLICATION, candidateId: CANDIDATE, jobId: JOB,
    scheduledAt: new Date(WHEN), updatedAt: NOW,
  });
}

async function cleanup() {
  await db.delete(organization).where(eq(organization.id, WS));
  await db.delete(user).where(inArray(user.id, [USER, OWNER]));
}

async function run(testCase: Case, attempts: number) {
  await reset();
  await testCase.setup?.();
  for (const mock of [mocks.send, mocks.alert, mocks.conversation, mocks.publishOfferEvents]) mock.mockClear();
  await db.insert(emailOutbox).values({
    id: ROW, workspaceId: WS, kind: testCase.kind, payload: testCase.payload(), dedupeKey: "golden",
    attempts, actorId: testCase.actor ? USER : null,
  });
  const result = await processEmailOutbox({ ids: [ROW], workspaceId: WS });
  const [row] = await db.select().from(emailOutbox).where(eq(emailOutbox.id, ROW));
  const [offer] = await db.select({ status: offers.status }).from(offers).where(eq(offers.id, OFFER));
  const activity = await db
    .select({ type: activityEvents.type, actorId: activityEvents.actorId, metadata: activityEvents.metadata })
    .from(activityEvents)
    .where(eq(activityEvents.workspaceId, WS))
    .orderBy(asc(activityEvents.type));

  const sends = [];
  for (const [workspaceId, options, actorUserId] of mocks.send.mock.calls) {
    const { react, attachments, ...rest } = options;
    sends.push({
      workspaceId,
      actorUserId: actorUserId ?? null,
      ...rest,
      attachments: attachments?.map((a: Record<string, unknown>) => ({ ...a, content: readable(a.content) })),
      html: await html(react),
      text: await renderEmailText(react),
    });
  }
  return {
    result,
    sends,
    row: {
      status: row!.status,
      attempts: row!.attempts,
      lastError: row!.lastError,
      providerMessageId: row!.providerMessageId,
      sent: row!.sentAt !== null,
      retryScheduled: row!.nextRetryAt !== null,
      locked: row!.lockedBy !== null,
    },
    alerts: mocks.alert.mock.calls.map(([alert]) => alert),
    conversations: mocks.conversation.mock.calls.map(([message]) => message),
    offerStatus: offer?.status,
    offerEvents: mocks.publishOfferEvents.mock.calls.flatMap(([events]) => events.map((e: { eventName: string }) => e.eventName)),
    activity,
  };
}

describe.skipIf(!runPipelineIntegration)("outbox golden record", () => {
  beforeAll(async () => {
    vi.stubEnv("HARLY_URL", "https://ats.example.test");
    vi.stubEnv("BETTER_AUTH_SECRET", "golden-outbox-secret");
    vi.stubEnv("DEMO_MODE", "");
    // Encrypted payloads use the key derived from the auth secret above.
    vi.stubEnv("AI_ENCRYPTION_KEY", "");
    await seed();
  });
  afterAll(async () => {
    await cleanup();
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });
  beforeEach(() => {
    // Only the clock is faked: calendar files stamp the time they are built.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    mocks.send.mockReset().mockResolvedValue({ messageId: "<provider@example.test>", from: "Golden <jobs@example.test>", text: "provider text" });
    mocks.alert.mockReset().mockResolvedValue(undefined);
    mocks.conversation.mockReset().mockResolvedValue({ messageId: "m", threadId: "t", duplicate: false });
    mocks.publishOfferEvents.mockReset().mockResolvedValue(undefined);
    mocks.storageRead.mockReset().mockImplementation(async (key: string) => {
      if (key === "missing") throw new Error("not found");
      return Buffer.from(`file:${key}`);
    });
  });

  it("covers every kind", () => {
    expect(new Set(CASES.map((testCase) => testCase.kind)).size).toBe(23);
  });

  it.each(CASES)("$name", async (testCase) => {
    expect(await run(testCase, 0)).toMatchSnapshot();
  });

  it.each(CASES.filter((testCase) => testCase.failures))("$name: refused on the last attempt", async (testCase) => {
    mocks.send.mockResolvedValue(false);
    const { sends, ...outcome } = await run(testCase, 4);
    expect(sends).toHaveLength(1);
    expect(outcome).toMatchSnapshot();
  });

  it.each(CASES.filter((testCase) => testCase.failures))("$name: sender throws", async (testCase) => {
    mocks.send.mockRejectedValue(new Error("golden boom"));
    const { sends, ...outcome } = await run(testCase, 0);
    expect(sends).toHaveLength(1);
    expect(outcome).toMatchSnapshot();
  });

  it.each(CASES.filter((testCase) => testCase.failures))("$name: unknown delivery outcome", async (testCase) => {
    mocks.send.mockRejectedValue(new DeliveryOutcomeUnknownError("golden timeout"));
    const { sends, ...outcome } = await run(testCase, 0);
    expect(sends).toHaveLength(1);
    expect(outcome).toMatchSnapshot();
  });

  it.each([...new Map(CASES.map((testCase) => [testCase.kind, testCase])).keys()])(
    "enqueue %s: stored payload and default dedupe key",
    async (kind) => {
      await reset();
      await db.update(candidates).set({ preferredEmailLocale: "de" }).where(eq(candidates.id, CANDIDATE));
      const payloads = [
        { candidateEmail: EMAIL.toUpperCase() },
        { to: EMAIL },
        { offerId: OFFER },
        { recipientEmail: EMAIL },
      ];
      const stored = [];
      for (const payload of payloads) {
        const rowId = await enqueueEmailOutbox(WS, kind, payload);
        const [row] = await db.select().from(emailOutbox).where(eq(emailOutbox.id, rowId));
        stored.push({ payload: row!.payload, dedupeKey: row!.dedupeKey });
      }
      expect(stored).toMatchSnapshot();
    },
  );
});
