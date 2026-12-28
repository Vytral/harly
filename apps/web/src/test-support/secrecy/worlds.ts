/** Twin worlds: the same candidate, job and history in two workspaces. */

import { createHash, randomBytes, randomUUID } from "node:crypto";

import { and, eq, sql } from "drizzle-orm";

import {
  activityEvents,
  applicationStageHistory,
  applications,
  candidatePortalNotifications,
  candidates,
  consentRecords,
  db,
  defaultStageRows,
  documentAssociations,
  documentRequests,
  documents,
  emailOutbox,
  interviewHolds,
  interviewInvitations,
  interviews,
  interviewTemplates,
  jobStages,
  jobs,
  mailMessages,
  mailThreads,
  member,
  offers,
  organization,
  signatureEnvelopes,
  signatureRecipients,
  workspaceSettings,
} from "@harly/db";

import { invitationToken } from "@/features/scheduling/token";
import { createPortalSession } from "@/lib/portal-auth";

import { toData } from "./compare";
import { host } from "./host";

export type WorldOptions = {
  showStatus?: boolean;
  /** Hours until the upcoming interview. */
  interviewInHours?: number;
  /** The candidate also has an open application for the other job. */
  secondApplication?: boolean;
  /** Days since the application entered its stage; long enough to pass the response date. */
  enteredDaysAgo?: number;
  /** The job stopped taking applications. */
  jobClosed?: boolean;
};

export type World = {
  workspaceId: string;
  slug: string;
  jobSlug: string;
  userId: string;
  email: string;
  ip: string;
  signingToken: string;
  /** An open booking link and one already used. */
  bookingToken: string;
  bookedToken: string;
  /** An open link that offers one held time, made from an interview type. */
  offeredToken: string;
  ids: {
    candidate: string;
    job: string;
    otherJob: string;
    application: string;
    interview: string;
    offer: string;
    uploadRequest: string;
    signatureRequest: string;
    notification: string;
  };
  /** Every id of the world, by a name both twins share. */
  labels: Map<string, string>;
  /** Makes this world's candidate the signed-in one. */
  enter(): void;
  /** Runs the jobs behind the candidate and returns every email they received so far. */
  deliver(): Promise<unknown[]>;
};

const DAY = 86_400_000;
const sha = (value: string) => createHash("sha256").update(value).digest("hex");

export async function buildWorld(input: {
  base: Date;
  userId: string;
  tag: string;
  options?: WorldOptions;
}): Promise<World> {
  const { base, userId, tag, options = {} } = input;
  const at = (days: number) => new Date(base.getTime() + days * DAY);
  const labels = new Map<string, string>();
  const id = (label: string, value: string = randomUUID()) => {
    labels.set(value, label);
    return value;
  };
  const workspaceId = id("workspace", `secrecy-${tag}`);
  const slug = id("workspace slug", `secrecy-board-${tag}`);
  const email = `casey@example.test`;

  await db.insert(organization).values({ id: workspaceId, name: "Northwind", slug, createdAt: at(-60) });
  await db.insert(member).values({ id: id("member"), organizationId: workspaceId, userId, role: "admin", createdAt: at(-60) });
  await db.insert(workspaceSettings).values({
    organizationId: workspaceId,
    portalShowApplicationStatus: options.showStatus ?? true,
    portalShowHiringTeam: true,
    candidateResponseDays: 30,
    candidatePortalEnabled: true,
    candidateMessagesEnabled: true,
    candidateWithdrawEnabled: true,
    talentConsentMonths: 12,
    candidateSurveyEnabled: true,
  });

  async function addJob(label: string, title: string, jobSlug: string, publishedAt: Date) {
    const jobId = id(label);
    await db.insert(jobs).values({
      id: jobId,
      workspaceId,
      title,
      slug: jobSlug,
      employmentType: "full_time",
      workplaceType: "remote",
      description: "Synthetic role",
      applicationConfig: { sections: { profile: { resume: { visibility: "disabled" } } } } as never,
      status: options.jobClosed ? "closed" : "open",
      // Never the same moment: lists ordered by it would come out in any order.
      publishedAt,
      createdAt: at(-30),
      updatedAt: at(-30),
      createdById: userId,
    });
    // Every stage says something of its own, the outcome stages included, so that
    // showing the wrong stage or counting from the wrong day cannot look alike.
    const rows = await db
      .insert(jobStages)
      .values(
        defaultStageRows({ workspaceId, jobId }).map((stage, index) => ({
          ...stage,
          candidateNextStep: `Next after ${stage.kind}`,
          candidateResponseDays: 7 + index,
        })),
      )
      .returning();
    for (const row of rows) id(`${label} stage ${row.kind ?? row.order}`, row.id);
    return { jobId, stages: Object.fromEntries(rows.map((row) => [row.kind, row.id])) as Record<string, string> };
  }
  const main = await addJob("job", "Backend Engineer", "backend-engineer", at(-30));
  const other = await addJob("other job", "Data Analyst", "data-analyst", at(-31));

  const candidateId = id("candidate");
  await db.insert(candidates).values({
    id: candidateId,
    workspaceId,
    firstName: "Casey",
    lastName: "Doe",
    email,
    createdAt: at(-20),
    updatedAt: at(-20),
  });

  async function apply(label: string, job: typeof main, stage: string, appliedAt: Date, updatedAt: Date) {
    const applicationId = id(label);
    await db.insert(applications).values({
      id: applicationId,
      workspaceId,
      candidateId,
      jobId: job.jobId,
      currentStageId: job.stages[stage]!,
      status: "active",
      appliedAt,
      createdAt: appliedAt,
      updatedAt,
    });
    await db.insert(applicationStageHistory).values([
      { workspaceId, applicationId, fromStageId: null, toStageId: job.stages.applied!, movedById: userId, createdAt: appliedAt },
      { workspaceId, applicationId, fromStageId: job.stages.applied!, toStageId: job.stages[stage]!, movedById: userId, createdAt: updatedAt },
    ]);
    return applicationId;
  }
  const entered = options.enteredDaysAgo ?? 3;
  const applicationId = await apply("application", main, "interview", at(-entered - 7), at(-entered));
  if (options.secondApplication) await apply("other application", other, "screening", at(-8), at(-5));

  async function addInterview(label: string, scheduledAt: Date, status: "scheduled" | "completed" | "canceled") {
    const interviewId = id(label);
    await db.insert(interviews).values({
      id: interviewId,
      workspaceId,
      applicationId,
      candidateId,
      jobId: main.jobId,
      title: label,
      scheduledAt,
      status,
      // A past interview with someone to ask would be picked up by the feedback
      // cron of whatever else runs against this database.
      interviewerId: status === "scheduled" ? userId : null,
      // Only the upcoming one may be due a reminder.
      reminderSentAt: status === "scheduled" ? null : at(-9),
      createdAt: at(-9),
      updatedAt: at(-7),
    });
    return interviewId;
  }
  const interviewHours = options.interviewInHours ?? 24 * 5;
  const interviewId = await addInterview("upcoming interview", new Date(base.getTime() + interviewHours * 3_600_000), "scheduled");
  await addInterview("completed interview", at(-4), "completed");
  await addInterview("canceled interview", at(-6), "canceled");

  // Start times lie on the half hour. The notice ends between two of them, so the
  // first time offered neither disappears nor enters the 24 hour reminder while
  // the twins are compared one after the other.
  const minNoticeMins = 24 * 60 + ((45 - (base.getUTCMinutes() % 30)) % 30);
  const rules = {
    minNoticeMins,
    v: 1 as const,
    type: "technical",
    mode: "video",
    durationMins: 30,
    // With `expiresAt` ten days out, the first reminder is due at `base`.
    expiryDays: 14,
    reminderDays: [2, 5],
    groups: [{ mode: "all", userIds: [userId] }],
  };
  async function invite(label: string, booked: string | null) {
    const invitationId = id(`${label} invitation`);
    await db.insert(interviewInvitations).values({
      id: invitationId,
      workspaceId,
      applicationId,
      candidateId,
      jobId: main.jobId,
      rules,
      status: booked ? "booked" : "open",
      interviewId: booked,
      expiresAt: at(10),
      createdById: userId,
      createdAt: at(booked ? -9 : -1),
      updatedAt: at(-1),
    });
    return { invitationId, token: id(`${label} link`, invitationToken(invitationId, 1)) };
  }
  const openInvitation = await invite("open", null);
  const usedInvitation = await invite("used", interviewId);

  // An interview type, the default of the job and its stages, and a held offer.
  const templateId = id("interview type");
  await db.insert(interviewTemplates).values({ id: templateId, workspaceId, name: "Technical", rules });
  await db.update(jobs).set({ interviewTemplateId: templateId }).where(eq(jobs.id, main.jobId));
  await db.update(jobStages).set({ interviewTemplateId: templateId }).where(eq(jobStages.jobId, main.jobId));
  // A weekday at 10:00 UTC inside the default hours, the same in both twins.
  const offered = at(3);
  offered.setUTCHours(10, 0, 0, 0);
  while ([0, 6].includes(offered.getUTCDay())) offered.setUTCDate(offered.getUTCDate() + 1);
  const offeredId = id("offered invitation");
  const offeredEnd = new Date(offered.getTime() + 30 * 60_000);
  await db.insert(interviewInvitations).values({
    id: offeredId,
    workspaceId,
    applicationId,
    candidateId,
    jobId: main.jobId,
    templateId,
    rules,
    offeredSlots: [{ start: offered.toISOString(), end: offeredEnd.toISOString() }],
    expiresAt: at(10),
    createdById: userId,
    // Its own moment, so lists ordered by it agree in both twins.
    createdAt: at(-2),
    updatedAt: at(-2),
  });
  await db.insert(interviewHolds).values({
    workspaceId,
    invitationId: offeredId,
    userId,
    startsAt: offered,
    endsAt: offeredEnd,
  });
  // Sent before the rejection and still in the queue when it happens.
  await db.insert(emailOutbox).values({
    workspaceId,
    kind: "interview.invitation",
    // The key the product gives it: reminders look for it.
    dedupeKey: `interview-invitation:${openInvitation.invitationId}:1:sent`,
    payload: {
      invitationId: openInvitation.invitationId,
      tokenVersion: 1,
      candidateEmail: email,
      candidateName: "Casey Doe",
      companyName: "Northwind",
      jobTitle: "Backend Engineer",
      interviewTypeId: "technical",
      modeId: "video",
      durationMins: 30,
    },
  });

  const offerId = id("offer");
  await db.insert(offers).values({
    id: offerId,
    workspaceId,
    applicationId,
    candidateId,
    jobId: main.jobId,
    title: "Earlier offer",
    status: "declined",
    decidedAt: at(-4),
    createdById: userId,
    createdAt: at(-5),
    updatedAt: at(-4),
  });

  const uploadRequest = id("upload request");
  await db.insert(documentRequests).values({
    id: uploadRequest,
    workspaceId,
    applicationId,
    candidateId,
    title: "Proof of address",
    status: "pending",
    dueAt: at(9),
    createdAt: at(-2),
    updatedAt: at(-2),
  });

  // An accepted document that still waits for the candidate's signature.
  const signingToken = id("signing token", randomBytes(32).toString("base64url"));
  const [envelope] = await db
    .insert(signatureEnvelopes)
    .values({
      id: id("envelope"),
      workspaceId,
      provider: "native",
      providerEnvelopeId: id("provider envelope", `native:${randomUUID()}`),
      kind: "document",
      status: "sent",
      createdById: userId,
      createdAt: at(-2),
      updatedAt: at(-2),
    })
    .returning({ id: signatureEnvelopes.id });
  await db.insert(signatureRecipients).values({
    id: id("signer"),
    workspaceId,
    envelopeId: envelope!.id,
    providerRecipientId: `native-token:${sha(signingToken)}`,
    email,
    name: "Casey Doe",
    routingOrder: 1,
    status: "sent",
    linkExpiresAt: at(10),
  });
  const documentId = id("document");
  await db.insert(documents).values({
    id: documentId,
    workspaceId,
    name: "Agreement",
    originalName: "agreement.pdf",
    mimeType: "application/pdf",
    sizeBytes: 1,
    checksum: "0".repeat(64),
    storageKey: id("document key", `tests/secrecy/${randomUUID()}.pdf`),
    signatureStatus: "pending",
    signatureProvider: "native",
    signatureEnvelopeRefId: envelope!.id,
    createdAt: at(-2),
    updatedAt: at(-2),
  });
  const signatureRequest = id("signature request");
  await db.insert(documentRequests).values({
    id: signatureRequest,
    workspaceId,
    applicationId,
    candidateId,
    title: "Signed agreement",
    status: "accepted",
    documentId,
    createdAt: at(-3),
    updatedAt: at(-2),
  });
  await db.insert(documentAssociations).values({ workspaceId, documentId, targetType: "application", targetId: applicationId });

  const notification = id("notification");
  await db.insert(candidatePortalNotifications).values({
    id: notification,
    workspaceId,
    candidateId,
    type: "interview_scheduled",
    title: "Interview booked",
    createdAt: at(-9),
  });
  const [thread] = await db
    .insert(mailThreads)
    .values({ id: id("mail thread"), workspaceId, candidateId, source: "provider", subject: "Welcome", normalizedSubject: "welcome", participantEmail: email, lastMessageAt: at(-9) })
    .returning({ id: mailThreads.id });
  await db.insert(mailMessages).values({
    workspaceId,
    threadId: thread!.id,
    candidateId,
    direction: "outbound",
    fromEmail: "team@example.test",
    toEmails: [email],
    subject: "Welcome",
    textBody: "Hello Casey",
    messageId: `<${randomUUID()}@example.test>`,
    receivedAt: at(-9),
  });
  // A portal conversation: their question, the team's answer and its notice,
  // and mail in the same thread that is not for them.
  const [conversation] = await db
    .insert(mailThreads)
    .values({ id: id("portal thread"), workspaceId, candidateId, applicationId, source: "provider", subject: "Question", normalizedSubject: "question", participantEmail: email, portalAt: at(-6), lastMessageAt: at(-5) })
    .returning({ id: mailThreads.id });
  await db.insert(mailMessages).values(
    [
      { direction: "inbound" as const, fromEmail: email, toEmails: [], textBody: "When will I hear from you?", receivedAt: at(-6) },
      { direction: "outbound" as const, fromEmail: "team@example.test", toEmails: [email], textBody: "Soon.", receivedAt: at(-5) },
      // Not the same moment as the answer: the export orders by it alone.
      { direction: "inbound" as const, fromEmail: "colleague@example.test", toEmails: ["team@example.test"], textBody: "Internal remark", receivedAt: at(-4.9) },
    ].map((message) => ({
      ...message,
      workspaceId,
      threadId: conversation!.id,
      candidateId,
      applicationId,
      subject: "Question",
      messageId: `<${randomUUID()}@example.test>`,
    })),
  );
  await db.insert(candidatePortalNotifications).values({
    id: id("message notification"),
    workspaceId,
    candidateId,
    type: "message_received",
    title: "New message",
    metadata: { applicationId },
    createdAt: at(-5),
  });
  await db.insert(consentRecords).values({
    workspaceId,
    candidateId,
    consentType: "data_processing",
    consentText: "I agree",
    granted: true,
    createdAt: at(-10),
  });

  const sessionToken = await createPortalSession(candidateId, workspaceId);
  const enter = () => {
    host.sessionToken = sessionToken;
  };

  return {
    workspaceId,
    slug,
    jobSlug: "backend-engineer",
    userId,
    email,
    ip: `10.${randomBytes(3).join(".")}`,
    signingToken,
    bookingToken: openInvitation.token,
    bookedToken: usedInvitation.token,
    offeredToken: id("offered link", invitationToken(offeredId, 1)),
    labels,
    enter,
    ids: {
      candidate: candidateId,
      job: main.jobId,
      otherJob: other.jobId,
      application: applicationId,
      interview: interviewId,
      offer: offerId,
      uploadRequest,
      signatureRequest,
      notification,
    },
    deliver: () => deliver(workspaceId, email),
  };
}

export async function settle() {
  while (host.pending.length > 0) await host.pending.shift();
}

async function deliver(workspaceId: string, email: string) {
  const { cancelInterviewsAfterRejectionNotice } = await import("@/features/interviews/closed-applications");
  const { sendInterviewReminders } = await import("@/features/interviews/reminders");
  const { processEmailOutbox } = await import("@/lib/email/outbox-processor");
  await settle();
  // The email first: once it left, any run of the sweep may follow it, here or
  // in another test, so it always runs here.
  await processEmailOutbox({ workspaceId });
  await cancelInterviewsAfterRejectionNotice(db, { workspaceId });
  await sendInterviewReminders(new Date(), 100, { workspaceId });
  await processEmailOutbox({ workspaceId });
  await settle();

  const received = host.mailbox.filter((mail) => mail.workspaceId === workspaceId && mail.options.to === email);
  const mails = await Promise.all(
    received.map(async ({ options }) => {
      const { react, attachments, ...rest } = options as { react?: unknown; attachments?: Array<Record<string, unknown>> };
      return {
        ...rest,
        body: await toData(react),
        attachments: attachments?.map((file) => ({
          ...file,
          // The revision and the stamp are the moment the file was built.
          content: String(file.content).replace(/^(DTSTAMP|SEQUENCE):.*$/gm, "$1:<now>"),
        })),
      };
    }),
  );
  // Which of two emails queued together leaves first is not promised.
  return mails.sort((a, b) => JSON.stringify([(a as { subject?: string }).subject]).localeCompare(JSON.stringify([(b as { subject?: string }).subject])));
}

/** Moves the moment the candidate is due to hear, and the rows dated by it. */
export async function moveNotice(world: World, due: Date) {
  const before = new Date(due.getTime() - 60_000);
  await db
    .update(activityEvents)
    .set({ metadata: sql`${activityEvents.metadata} || jsonb_build_object('candidateNoticeAt', ${due.toISOString()}::text)` })
    .where(
      and(
        eq(activityEvents.workspaceId, world.workspaceId),
        eq(activityEvents.type, "application.rejected"),
        sql`${activityEvents.metadata}->>'candidateNoticeAt' is not null`,
      ),
    );
  const held = and(eq(emailOutbox.workspaceId, world.workspaceId), eq(emailOutbox.kind, "pipeline.rejected"));
  await db.update(emailOutbox).set({ sendAt: due }).where(and(held, eq(emailOutbox.status, "pending")));
  // What happened to the email so far happened before it was due.
  await db.update(emailOutbox).set({ updatedAt: before }).where(held);
  await db
    .update(candidatePortalNotifications)
    .set({ createdAt: due })
    .where(
      and(
        eq(candidatePortalNotifications.workspaceId, world.workspaceId),
        eq(candidatePortalNotifications.type, "application_rejected"),
      ),
    );
}
