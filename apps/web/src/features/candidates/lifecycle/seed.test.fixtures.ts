import { randomUUID } from "node:crypto";

import { eq, sql } from "drizzle-orm";

import * as t from "@harly/db";
import { db } from "@harly/db";

import type { PipelineFixture } from "@/test-support/pipeline-fixture";

export const LONG_AGO = new Date(Date.now() - 400 * 24 * 60 * 60 * 1000);
const LATER = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
const sha = () => (randomUUID() + randomUUID()).replaceAll("-", "").slice(0, 64);

export type SeededCandidate = {
  candidateId: string;
  applicationId: string;
  email: string;
  word: string;
  /** Every id this seed created, by a stable name. */
  ids: Record<string, string>;
};

// Queue rows are seeded as finished, so no worker of another test claims them.

/**
 * One rejected candidate with a row in every table that is linked to a
 * candidate, an application, one of their records or one of their addresses.
 * `word` is in every free-text place.
 */
export async function seedCandidate(
  fx: PipelineFixture,
  word: string,
  options: { trashed?: boolean } = {},
): Promise<SeededCandidate> {
  const workspaceId = fx.workspaceId;
  const userId = fx.userId;
  const text = `${word} wrote this`;
  const email = `${word}@example.test`;
  const json = { text };
  const ids: Record<string, string> = {};
  const id = (name: string, value: string = randomUUID()) => (ids[name] = value);
  const key = (name: string) => `workspaces/${workspaceId}/${name}/${word}`;

  const candidateId = id("candidate");
  await db.insert(t.candidates).values({
    id: candidateId,
    workspaceId,
    firstName: word,
    lastName: word,
    email,
    phone: text,
    address: text,
    location: text,
    linkedinUrl: text,
    githubUrl: text,
    websiteUrl: text,
    avatarUrl: key("avatar"),
    headline: text,
    summary: text,
    skills: [text],
    educationEntries: [json] as never,
    experienceEntries: [json] as never,
    searchText: text,
    earliestStartDate: "2030-01-01",
    noticePeriod: text,
    interviewAvailability: text,
    deletedAt: options.trashed ? LONG_AGO : null,
    updatedAt: LONG_AGO,
  });
  const own = { workspaceId, candidateId };
  // A member's list view, named after the person.
  await db.insert(t.savedViews).values({
    workspaceId,
    userId,
    surface: "candidates",
    name: `${word} ${word} follow up`,
    query: "status=rejected",
    visibility: "workspace",
  });
  const applicationId = id("application");
  await db.insert(t.applications).values({
    id: applicationId,
    ...own,
    jobId: fx.jobId,
    currentStageId: fx.stages.rejected!.id,
    status: "rejected",
    source: "linkedin",
    coverLetter: text,
    rejectionReasonCode: "other",
    rejectionNote: text,
    rejectedAt: LONG_AGO,
    snapshot: { firstName: word, email, resumeUrl: key("snapshot-resume") },
    updatedAt: LONG_AGO,
  });
  const inApp = { workspaceId, applicationId };
  await db.insert(t.applicationStageHistory).values({
    ...inApp,
    toStageId: fx.stages.rejected!.id,
  });
  const questionId = randomUUID();
  await db.insert(t.applicationQuestions).values({
    id: questionId,
    workspaceId,
    jobId: fx.jobId,
    key: questionId,
    label: "Why",
    type: "long_text",
    order: 1,
  });
  await db.insert(t.applicationAnswers).values({ ...inApp, questionId, answer: text });

  // Interviews, offers, assessments.
  const interviewId = id("interview");
  await db.insert(t.interviews).values({
    id: interviewId,
    ...own,
    applicationId,
    jobId: fx.jobId,
    title: text,
    location: text,
    notes: text,
    candidateMessage: text,
    rescheduleRequestNote: text,
    briefContent: json,
    status: "completed",
    scheduledAt: LONG_AGO,
    updatedAt: LONG_AGO,
  });
  await db.insert(t.interviewSyncs).values({ workspaceId, interviewId, provider: "zoom", lastError: text });
  await db.insert(t.interviewParticipants).values({ workspaceId, interviewId, userId });
  await db.insert(t.interviewFeedbackRequests).values({ workspaceId, interviewId, userId, note: text, dueAt: LONG_AGO });
  const invitationId = id("invitation");
  await db.insert(t.interviewInvitations).values({
    id: invitationId,
    ...own,
    applicationId,
    jobId: fx.jobId,
    rules: { v: 1, candidateMessage: text, duration: 30 },
    status: "open",
    offeredSlots: [{ start: "2030-01-01T10:00:00Z", end: "2030-01-01T11:00:00Z" }],
    expiresAt: LATER,
    candidateTimeZone: text,
    candidateNote: text,
    noteAt: LONG_AGO,
    updatedAt: LONG_AGO,
  });
  await db.insert(t.interviewHolds).values({
    workspaceId,
    invitationId,
    userId,
    startsAt: LATER,
    endsAt: new Date(LATER.getTime() + 3600_000),
  });
  const scorecardId = id("scorecard");
  await db.insert(t.scorecards).values({
    id: scorecardId,
    ...own,
    applicationId,
    authorId: userId,
    rating: "strong",
    comment: text,
    criteria: [{ label: "Craft", score: 4, weight: 0.5, evidence: text, note: text }],
    updatedAt: LONG_AGO,
  });
  const offerId = id("offer");
  const envelopeId = id("envelope");
  await db.insert(t.signatureEnvelopes).values({
    id: envelopeId,
    workspaceId,
    providerEnvelopeId: randomUUID(),
    status: "voided",
    subject: text,
    message: text,
    voidReason: text,
    documentName: text,
  });
  await db.insert(t.offers).values({
    id: offerId,
    ...own,
    applicationId,
    jobId: fx.jobId,
    status: "declined",
    title: text,
    salaryAmount: 1000,
    equity: text,
    notes: text,
    declineReasonCode: "other",
    declineReason: text,
    createdById: userId,
    signatureEnvelopeRefId: envelopeId,
    updatedAt: LONG_AGO,
  });
  await db.insert(t.offerApprovals).values({ workspaceId, offerId, status: "approved", requestNote: text, decisionComment: text, termsHash: "hash" });
  await db.insert(t.candidateRequests).values({
    ...inApp,
    offerId,
    kind: "offer_counter",
    status: "open",
    payload: { note: text, typedName: word, requestedExpiresAt: "2030-01-01" },
    answerNote: text,
  });
  await db.insert(t.candidateSurveyInvites).values({ ...inApp, sendAfter: LATER });
  await db.insert(t.candidateSurveyResponses).values({ workspaceId, jobId: fx.jobId, outcome: "rejected", rating: 3, comment: "anonymous answer", month: "2030-01-01" });

  const noteId = id("note");
  await db.insert(t.candidateNotes).values({ id: noteId, ...own, authorId: userId, body: text, mentions: [{ userId, name: word }], updatedAt: LONG_AGO });
  const taskId = id("task");
  await db.insert(t.tasks).values({ id: taskId, ...own, title: text, description: text, ownerId: userId, createdById: userId });
  await db.insert(t.tasks).values({ id: id("task2"), workspaceId, interviewId, title: `${text} by interview`, ownerId: userId, createdById: userId });
  await db.insert(t.candidateTags).values({ ...own, label: text });
  await db.insert(t.candidateReferrals).values({ ...own, referredById: userId, createdById: userId, note: text });
  await db.insert(t.poolEntries).values({ ...own, addedById: userId, reason: text, removedAt: LONG_AGO });
  await db.insert(t.subscriptions).values({ ...own, userId, state: "following" });

  // Files and documents.
  const fileId = id("file");
  await db.insert(t.candidateFiles).values({ id: fileId, ...own, fileName: text, fileUrl: key("files"), parsedSummary: text, parsedSkills: [text] });
  const documentId = id("document");
  await db.insert(t.documents).values({ id: documentId, workspaceId, name: text, originalName: text, mimeType: "application/pdf", sizeBytes: 1, checksum: "x", storageKey: key("documents") });
  await db.insert(t.documentVersions).values({ workspaceId, documentId, versionNumber: 1, storageKey: key("versions"), sizeBytes: 1, checksum: "x" });
  await db.insert(t.documentAssociations).values({ workspaceId, documentId, targetType: "candidate", targetId: candidateId });
  await db.insert(t.signatureArtifacts).values({ workspaceId, envelopeId, documentId, kind: "signed", storageKey: key("artifacts"), mimeType: "application/pdf", sizeBytes: 1, checksum: "x" });
  const packageId = id("package");
  await db.insert(t.documentRequestPackages).values({ id: packageId, ...own, applicationId });
  await db.insert(t.documentRequests).values({ ...own, applicationId, packageId, title: text, instructions: text, reviewNote: text });
  await db.insert(t.savedSignatures).values({ workspaceId, ownerType: "candidate", ownerId: candidateId, storageKey: key("signatures"), mimeType: "image/png", sizeBytes: 1, checksum: "x" });
  await db.insert(t.signatureRecipients).values({ workspaceId, envelopeId, providerRecipientId: "1", email, name: word, declinedReason: text, clientUserId: candidateId });
  await db.insert(t.signatureEvents).values({ workspaceId, envelopeId, eventKey: randomUUID(), eventType: "sent", payload: json });
  await db.insert(t.signatureEvidenceEvents).values({ workspaceId, envelopeId, eventType: "sent", payload: json, currentHash: randomUUID() });

  // Evaluations.
  const evaluationId = id("evaluation");
  await db.insert(t.aiEvaluations).values({ id: evaluationId, ...own, applicationId, jobId: fx.jobId, provider: "rules", modelId: "rules-v2", recommendation: "maybe", summary: text });
  await db.insert(t.aiEvaluationRevisions).values({ ...inApp, evaluationId, revision: 1, snapshot: json });
  await db.insert(t.evaluationCriterionResults).values({ evaluationId, criterionKey: "craft", label: "Craft", status: "met" });
  await db.insert(t.evaluationReviews).values({ ...inApp, evaluationId, criterionKey: "craft", action: "override", fromStatus: "met", toStatus: "partial", note: text, reviewerId: userId });
  await db.update(t.aiEvaluations).set({ reviewedScore: 70, reviewedById: userId, reviewedAt: LONG_AGO }).where(eq(t.aiEvaluations.id, evaluationId));
  await db.insert(t.hiringDecisions).values({ ...inApp, outcome: "do_not_proceed", rationale: text, rejectionReasonCode: "other", snapshot: json, decidedById: userId });
  await db.insert(t.evaluationJobs).values({ ...own, applicationId, jobId: fx.jobId, dedupeKey: randomUUID(), status: "completed" });
  await db.insert(t.candidateEmbeddings).values({ ...own, model: "m", embedding: [0.1], sourceHash: "x" });
  await db.insert(t.candidateDemographics).values({ ...own, consentAt: LONG_AGO });

  // Correspondence and portal.
  const candidateMessageId = id("candidateMessage");
  await db.insert(t.candidateMessages).values({ id: candidateMessageId, ...own, applicationId, toEmail: email, subject: text, body: text, attachments: [{ storageKey: `mailboxes/${workspaceId}/legacy/${word}` }] as never });
  const threadId = id("thread");
  await db.insert(t.mailThreads).values({ id: threadId, workspaceId, source: "smtp", subject: text, normalizedSubject: text, participantEmail: email, candidateId });
  const mailMessageId = id("mailMessage");
  await db.insert(t.mailMessages).values({ id: mailMessageId, workspaceId, threadId, candidateId, direction: "inbound", fromEmail: email, subject: text, textBody: text });
  await db.insert(t.mailAttachments).values({ workspaceId, messageId: mailMessageId, filename: text, contentType: "text/plain", size: 1, storageKey: `mailboxes/${workspaceId}/attachments/${word}` });
  await db.insert(t.mailUnificationMigrations).values({ workspaceId, candidateMessageId, mailMessageId, fingerprint: randomUUID() });
  await db.insert(t.mailIdempotencyKeys).values({ ...own, applicationId, threadId, mailMessageId, idempotencyKey: randomUUID(), messageId: randomUUID(), payloadHash: "x", error: text });
  await db.insert(t.candidatePortalSessions).values({ ...own, tokenHash: randomUUID(), expiresAt: LATER });
  await db.insert(t.candidatePortalCredentials).values({ ...own, passwordHash: "x" });
  await db.insert(t.candidatePortalCodes).values({ ...own, kind: "reset", codeHash: randomUUID(), expiresAt: LATER });
  await db.insert(t.candidatePortalPasskeys).values({ ...own, credentialId: randomUUID(), credentialPublicKey: "x", deviceType: "singleDevice" });
  await db.insert(t.candidatePortalChallenges).values({ ...own, challenge: randomUUID(), type: "authentication", expiresAt: LATER });
  await db.insert(t.candidatePortalNotifications).values({ ...own, type: "message", title: text });
  await db.insert(t.candidatePortalMagicLinks).values({ workspaceId, email, tokenHash: randomUUID(), expiresAt: LATER });
  const recordId = id("consent");
  await db.insert(t.consentRecords).values({ id: recordId, ...own, applicationId, consentType: "data_processing", consentText: text, granted: true, userAgent: text });
  await db.insert(t.talentConsents).values({ ...own, consentRecordId: recordId, purpose: "talent_pool", textVersion: "1", textHash: "hash", locale: "en", source: "portal", grantedAt: LONG_AGO, expiresAt: new Date(LONG_AGO.getTime() + 86_400_000) });
  await db.insert(t.candidateLinks).values({ ...own, applicationId, purpose: "withdraw", tokenHash: sha(), expiresAt: LATER });
  const draftId = id("draft");
  await db.insert(t.applicationDrafts).values({ id: draftId, workspaceId, jobId: fx.jobId, email, emailHash: sha(), data: json, resumeKey: key("drafts"), expiresAt: LATER, updatedAt: LONG_AGO });
  await db.insert(t.candidateLinks).values({ workspaceId, purpose: "resume_draft", tokenHash: sha(), data: { draftId }, expiresAt: LATER });
  const alertId = id("alert");
  await db.insert(t.jobAlertSubscriptions).values({ id: alertId, workspaceId, email, emailHash: sha(), filters: { departments: [word] }, confirmedAt: LONG_AGO });
  await db.insert(t.candidateLinks).values({ workspaceId, purpose: "job_alert", tokenHash: sha(), data: { subscriptionId: alertId }, expiresAt: LATER });
  await db.insert(t.dsarRequests).values({ ...own, type: "erasure", status: "completed", notes: text });
  await db.insert(t.candidateDeletionJobs).values({ ...own, status: "completed", dedupeKey: randomUUID() });
  await db.insert(t.auditLogs).values({ workspaceId, action: "candidate.updated", resourceType: "candidate", resourceId: candidateId, metadata: json });
  await db.insert(t.emailSuppressions).values({ workspaceId, email, reason: "manual", detail: text });
  await db.insert(t.sampleDataItems).values({ workspaceId, batchId: randomUUID(), entityType: "candidate", entityId: candidateId });

  // Staff queues, bulk work, imports.
  const operationId = id("operation");
  await db.insert(t.bulkOperations).values({ id: operationId, workspaceId, createdById: userId, action: "tag", params: {}, status: "done", idempotencyKey: randomUUID() });
  await db.insert(t.bulkOperationItems).values({ workspaceId, operationId, candidateId, applicationId, status: "done" });
  const runId = id("importRun");
  await db.insert(t.importRuns).values({ id: runId, workspaceId, source: `csv-${word}`, status: "completed" });
  await db.insert(t.importItems).values({ workspaceId, runId, entity: "candidate", externalId: `ext-${word}`, candidateEmail: email, data: json, recordId: candidateId, status: "done" });
  await db.insert(t.importItems).values({ workspaceId, runId, entity: "note", externalId: `ext-note-${word}`, parentExternalId: `ext-${word}`, data: json, status: "done" });
  await db.insert(t.externalRefs).values({ workspaceId, source: "csv", entity: "candidate", externalId: `ref-${word}`, recordType: "candidate", recordId: candidateId, runId });
  await db.insert(t.externalRefs).values({ workspaceId, source: "csv", entity: "application", externalId: `ref-app-${word}`, recordType: "application", recordId: applicationId, runId });
  await db.insert(t.teamEmailQueue).values({ ...own, applicationId, userId, category: "c", type: "t", mode: "digest", dueAt: LATER, dedupeKey: randomUUID() });
  await db.insert(t.notifications).values([
    { workspaceId, userId, type: "task.assigned", title: `New task: ${text}`, href: "/dashboard/tasks" },
    { workspaceId, userId, type: "candidate.mentioned", title: text, href: `/dashboard/candidates/${candidateId}`, metadata: { candidateId } },
  ]);
  await db.insert(t.activityEvents).values([
    { workspaceId, entityType: "candidate", entityId: candidateId, type: "note.added", metadata: { noteId, preview: text } },
    { workspaceId, entityType: "application", entityId: applicationId, type: "offer.approval_approved", metadata: { title: text } },
    { workspaceId, entityType: "document", entityId: documentId, type: "document.signature_voided", metadata: { reason: text } },
  ]);

  // AI chats and stored copies.
  const conversationId = id("conversation");
  await db.insert(t.aiConversations).values({ id: conversationId, workspaceId, userId, title: text, candidateId });
  await db.insert(t.aiConversationCandidates).values({ conversationId, candidateId });
  await db.insert(t.aiMessages).values({ workspaceId, conversationId, role: "user", parts: [json] });
  await db.insert(t.aiActionReceipts).values({ workspaceId, actionId: randomUUID(), toolName: "add_note", requestHash: "x", status: "completed", result: { candidateId, text }, expiresAt: LATER });
  const [apiKey] = await db.insert(t.apiKeys).values({ workspaceId, name: "k", type: "secret", environment: "live", prefix: "p", last4: "0000", hashedKey: randomUUID(), scopes: [] }).returning();
  await db.insert(t.apiIdempotencyKeys).values({ workspaceId, apiKeyId: apiKey!.id, method: "POST", path: "/notes", idempotencyKey: randomUUID(), requestHash: "x", status: "completed", responseBody: { candidateId, text }, expiresAt: LATER });
  await db.insert(t.automationAiJobs).values({ workspaceId, actorId: userId, kind: "simulation", input: { applicationId, text }, result: json, error: text });
  await db.insert(t.automationAiProposals).values({ workspaceId, actorId: userId, name: "Follow up", graph: {}, layout: {}, simulation: { applicationId, text }, expiresAt: LATER });

  // Delivery queues: one found by its content, one only by its subject columns.
  await db.insert(t.emailOutbox).values({ workspaceId, kind: "pipeline.rejected", status: "sent", payload: { applicationId, text } });
  await db.insert(t.emailOutbox).values({ workspaceId, kind: "pipeline.rejected", status: "sent", payload: { to: email, text } });
  await db.insert(t.emailOutbox).values({ workspaceId, kind: "pipeline.rejected", status: "sent", payload: { subject: "columns only" }, candidateId, applicationId });
  const [endpoint] = await db.insert(t.webhookEndpoints).values({ workspaceId, url: "https://hooks.example.test", secretCiphertext: "x", secretIv: "x", secretTag: "x" }).returning();
  const [delivery] = await db.insert(t.webhookDeliveries).values({ workspaceId, endpointId: endpoint!.id, event: "scorecard.created", payload: { candidateId, text }, lastError: text, status: "failed" }).returning();
  await db.insert(t.webhookDeliveryAttempts).values({ workspaceId, deliveryId: delivery!.id, attempt: 1, status: "failed", responseBody: text, error: text, startedAt: LONG_AGO, finishedAt: LONG_AGO });
  await db.insert(t.slackDeliveries).values({ workspaceId, event: "interview.scheduled", channelId: "c", status: "sent", payload: { interviewId, text } });
  await db.insert(t.domainEventOutbox).values({ workspaceId, eventName: "note.added", eventVersion: 1, schemaVersion: 1, aggregateType: "candidate", aggregateId: candidateId, payload: json, publishedAt: new Date() });

  // Automations.
  const workflowId = id("workflow");
  await db.insert(t.workflowDefinitions).values({ id: workflowId, workspaceId, name: `Follow up ${word}`, triggerEvent: "application.rejected", trigger: {}, conditions: [], actions: [], createdById: userId });
  for (const [name, about] of [
    ["run", { triggerPayload: { applicationId, text } }],
    ["columnRun", { triggerPayload: { text }, candidateId, applicationId }],
  ] as const) {
    const wfRunId = id(name);
    // Not due: a scheduler of another suite on this database would take it, and
    // a candidate whose run is being executed is not erased until it ends.
    await db.insert(t.workflowRuns).values({ id: wfRunId, workspaceId, workflowId, triggerEvent: "application.rejected", contextSnapshot: json, conditionResult: json, error: text, status: "running", nextAttemptAt: new Date("2100-01-01"), updatedAt: LONG_AGO, ...about });
    const [execution] = await db.insert(t.workflowNodeExecutions).values({ workspaceId, runId: wfRunId, nodeId: "n", status: "waiting", inputSnapshot: json, output: json, errorDetails: json, effectKey: randomUUID() }).returning();
    await db.insert(t.workflowNodeAttempts).values({ workspaceId, executionId: execution!.id, attemptNo: 1, fenceToken: 1, status: "failed", errorDetails: json });
    await db.insert(t.workflowRunSteps).values({ workspaceId, runId: wfRunId, actionType: "note", actionInput: json, result: json });
    await db.insert(t.workflowActionEffects).values({ workspaceId, runId: wfRunId, stepIndex: 0, effectKey: randomUUID(), result: json, error: text });
  }
  await db.insert(t.workflowTriggerLog).values({ ...own, applicationId, workflowId, triggerEvent: "application.rejected", reason: "action_held", occurredOn: "2030-01-01" });

  return { candidateId, applicationId, email, word, ids };
}

/** Pairs need two records, so they are seeded apart from one candidate. */
export async function seedDismissal(workspaceId: string, a: string, b: string) {
  await db.execute(sql`
    insert into "candidate_duplicate_dismissals" ("workspace_id", "candidate_a_id", "candidate_b_id")
    values (${workspaceId}, least(${a}::uuid, ${b}::uuid), greatest(${a}::uuid, ${b}::uuid))
  `);
}

export const DATABASE_TABLES = sql`
  select table_name as "table" from information_schema.tables
  where table_schema = 'public' and table_type = 'BASE TABLE' order by 1
`;
