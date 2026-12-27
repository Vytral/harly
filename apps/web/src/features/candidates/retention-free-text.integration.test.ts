import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";

import * as t from "@harly/db";
import { db } from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

const storageDelete = vi.hoisted(() => vi.fn());
vi.mock("@/lib/storage", () => ({ storage: { delete: storageDelete } }));
vi.mock("@/lib/logger", () => {
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), child: () => logger };
  return { createLogger: () => logger, getServerLogger: () => logger };
});

import {
  anonymizeCandidateForRetention,
  cleanAnonymizedCandidate,
  findAnonymizedCandidatesToClean,
} from "./retention";
import { findCandidatePayloads } from "./retention-copies";

const LONG_AGO = new Date(Date.now() - 400 * 24 * 60 * 60 * 1000);
/** Queue rows are seeded where no worker of another suite, on the same database, takes them. */
const LATER = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);

/** Columns that keep the words on purpose. Each one is for the maintainer to decide. */
const RETAINED: Record<string, string> = {
  "scorecards.criteria": "the criterion name: a score means nothing without it",
  "offers.title": "offer term: the role offered",
  "offers.equity": "offer term, like salary and title",
  "audit_logs.metadata": "audit log: evidence of who did what",
  "consent_records.consent_text": "proof of the consent given",
  "consent_records.user_agent": "proof of the consent given",
  "dsar_requests.notes": "record of how a data request was handled",
  "email_suppressions.detail": "keeps a do-not-mail decision enforceable",
  "email_suppressions.email": "keeps a do-not-mail decision enforceable",
  "signature_envelopes.subject": "signature evidence",
  "signature_envelopes.message": "signature evidence",
  "signature_envelopes.void_reason": "signature evidence",
  "signature_envelopes.document_name": "signature evidence",
  "signature_recipients.email": "signature evidence",
  "signature_recipients.name": "signature evidence",
  "signature_recipients.declined_reason": "signature evidence",
  "signature_events.payload": "signature evidence",
  "signature_evidence_events.payload": "signature evidence (hash chain)",
  "documents.storage_key": "where the signed file is",
  "documents.manual_signature_note": "the attestation that it was signed",
  "document_versions.storage_key": "where the signed file is",
  "signature_artifacts.storage_key": "where the signing certificate is",
};

/** `clearAssessmentText` removes these. */
const ASSESSMENT = [
  "candidate_notes.body",
  "candidate_notes.mentions",
  "scorecards.comment",
  "interviews.title",
  "interviews.location",
  "interviews.notes",
  "interviews.candidate_message",
  "interviews.reschedule_request_note",
  "interviews.brief_content",
  "interview_feedback_requests.note",
];

/** `clearExtendedCandidateData` removes these. */
const EXTENDED = [
  "ai_action_receipts.result",
  "ai_conversations.title",
  "ai_messages.parts",
  "api_idempotency_keys.response_body",
  "automation_ai_jobs.error",
  "automation_ai_jobs.input",
  "automation_ai_jobs.result",
  "automation_ai_proposals.simulation",
  "candidate_referrals.note",
  "candidate_tags.label",
  "document_requests.instructions",
  "document_requests.review_note",
  "document_requests.title",
  "interview_syncs.last_error",
  "mail_idempotency_keys.error",
  "offer_approvals.decision_comment",
  "offer_approvals.request_note",
  "offers.decline_reason",
  "offers.notes",
  "pool_entries.reason",
  "saved_signatures.storage_key",
  "tasks.description",
  "tasks.title",
  "workflow_action_effects.error",
  "workflow_action_effects.result",
  "workflow_node_attempts.error_details",
  "workflow_node_executions.error_details",
  "workflow_node_executions.input_snapshot",
  "workflow_node_executions.output",
  "workflow_run_steps.action_input",
  "workflow_run_steps.result",
  "workflow_runs.condition_result",
  "workflow_runs.context_snapshot",
  "workflow_runs.error",
  "workflow_runs.trigger_payload",
];

/** The profile, applications, correspondence, queues and files: covered since earlier versions. */
const EARLIER_COVERAGE = [
  "activity_events.metadata",
  "application_answers.answer",
  "applications.cover_letter",
  "applications.rejection_note",
  "applications.snapshot",
  "candidate_messages.body",
  "candidate_messages.subject",
  "candidate_messages.to_email",
  "candidate_portal_notifications.title",
  "candidates.address",
  "candidates.avatar_url",
  "candidates.education_entries",
  "candidates.email",
  "candidates.experience_entries",
  "candidates.first_name",
  "candidates.github_url",
  "candidates.headline",
  "candidates.last_name",
  "candidates.linkedin_url",
  "candidates.location",
  "candidates.phone",
  "candidates.skills",
  "candidates.summary",
  "candidates.website_url",
  "domain_event_outbox.payload",
  "email_outbox.payload",
  "mail_messages.from_email",
  "mail_messages.subject",
  "mail_messages.text_body",
  "mail_threads.normalized_subject",
  "mail_threads.participant_email",
  "mail_threads.subject",
  "notifications.title",
  "slack_deliveries.payload",
  "webhook_deliveries.last_error",
  "webhook_deliveries.payload",
  "webhook_delivery_attempts.error",
  "webhook_delivery_attempts.response_body",
  "workflow_webhook_receipts.external_event_id",
];

/** Only seeded where the candidate still has files. */
const FILES = [
  "candidate_files.file_name",
  "candidate_files.file_url",
  "candidate_files.parsed_skills",
  "candidate_files.parsed_summary",
  "documents.name",
  "documents.original_name",
];

/** Every text and jsonb column of the database that holds `needle`. */
async function columnsHolding(needle: string): Promise<string[]> {
  const columns = (await db.execute(sql`
    select c.table_name as "table", c.column_name as "column"
    from information_schema.columns c
    inner join information_schema.tables tb
      on tb.table_schema = c.table_schema and tb.table_name = c.table_name
    where c.table_schema = 'public' and tb.table_type = 'BASE TABLE'
      and c.data_type in ('text', 'character varying', 'character', 'json', 'jsonb', 'ARRAY')
    order by 1, 2
  `)) as unknown as Array<{ table: string; column: string }>;
  const found: string[] = [];
  for (const { table, column } of columns) {
    const rows = (await db.execute(sql`
      select 1 from ${sql.identifier(table)}
      where ${sql.identifier(column)}::text ilike ${`%${needle}%`} limit 1
    `)) as unknown as unknown[];
    if (rows.length > 0) found.push(`${table}.${column}`);
  }
  return found;
}

/** Every row, in any table, that mentions one of the needles, as stored. */
async function rowsMentioning(needles: string[]): Promise<string[]> {
  const tables = (await db.execute(sql`
    select table_name as "table" from information_schema.tables
    where table_schema = 'public' and table_type = 'BASE TABLE' order by 1
  `)) as unknown as Array<{ table: string }>;
  const out: string[] = [];
  for (const { table } of tables) {
    const rows = (await db.execute(sql`
      select to_jsonb(r)::text as row from ${sql.identifier(table)} r
      where ${sql.join(
        needles.map((needle) => sql`to_jsonb(r)::text like ${`%${needle}%`}`),
        sql` or `,
      )}
    `)) as unknown as Array<{ row: string }>;
    out.push(...rows.map((row) => `${table} ${row.row}`));
  }
  return out.sort();
}

describe.skipIf(!runPipelineIntegration)("retention removes what the team wrote (database)", { timeout: 60_000 }, () => {
  let fx: PipelineFixture;
  let elsewhere: PipelineFixture;

  beforeAll(async () => {
    fx = await createPipelineFixture();
    elsewhere = await createPipelineFixture();
  });
  beforeEach(() => {
    storageDelete.mockReset().mockResolvedValue(undefined);
  });
  afterAll(async () => {
    // Holds restrict document deletion; no fixture here leaves one behind.
    await fx?.cleanup();
    await elsewhere?.cleanup();
  });

  /**
   * A rejected candidate with `word` in every free-text place. `documents`
   * and files are left out for the upgrade case: they were already erased.
   */
  async function seed(f: PipelineFixture, word: string, options: { files: boolean }) {
    const workspaceId = f.workspaceId;
    const userId = f.userId;
    const text = `${word} wrote this`;
    const email = `${word}@example.test`;
    const json = { text };

    const [candidate] = await db
      .insert(t.candidates)
      .values({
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
        avatarUrl: text,
        headline: text,
        summary: text,
        skills: [text],
        educationEntries: [json] as never,
        experienceEntries: [json] as never,
        updatedAt: LONG_AGO,
      })
      .returning();
    const candidateId = candidate!.id;
    const [application] = await db
      .insert(t.applications)
      .values({
        workspaceId,
        candidateId,
        jobId: f.jobId,
        currentStageId: f.stages.rejected!.id,
        status: "rejected",
        source: "linkedin",
        coverLetter: text,
        rejectionReasonCode: "other",
        rejectionNote: text,
        rejectedAt: LONG_AGO,
        snapshot: { firstName: word, email },
        updatedAt: LONG_AGO,
      })
      .returning();
    const applicationId = application!.id;
    const own = { workspaceId, candidateId };

    const [note] = await db
      .insert(t.candidateNotes)
      .values({ ...own, authorId: userId, body: text, mentions: [{ userId, name: word }], updatedAt: LONG_AGO })
      .returning();
    const [interview] = await db
      .insert(t.interviews)
      .values({
        ...own,
        applicationId,
        jobId: f.jobId,
        title: text,
        location: text,
        notes: text,
        candidateMessage: text,
        rescheduleRequestNote: text,
        briefContent: json,
        status: "completed",
        scheduledAt: LONG_AGO,
        updatedAt: LONG_AGO,
      })
      .returning();
    const interviewId = interview!.id;
    await db.insert(t.interviewSyncs).values({ workspaceId, interviewId, provider: "zoom", status: "abandoned", lastError: text });
    await db.insert(t.interviewFeedbackRequests).values({
      workspaceId,
      interviewId,
      userId,
      note: text,
      status: "waived",
      dueAt: LATER,
    });
    const [scorecard] = await db
      .insert(t.scorecards)
      .values({
        ...own,
        applicationId,
        authorId: userId,
        rating: "strong",
        comment: text,
        criteria: [
          { label: text, score: 4, weight: 0.5, evidence: text, note: text, anything: { text } },
          { label: text },
        ],
        updatedAt: LONG_AGO,
      })
      .returning();
    const [offer] = await db
      .insert(t.offers)
      .values({
        ...own,
        applicationId,
        jobId: f.jobId,
        status: "declined",
        title: text,
        salaryAmount: 1000,
        equity: text,
        notes: text,
        declineReasonCode: "other",
        declineReason: text,
        createdById: userId,
        updatedAt: LONG_AGO,
      })
      .returning();
    const offerId = offer!.id;
    await db.insert(t.offerApprovals).values({
      workspaceId,
      offerId,
      status: "approved",
      requestNote: text,
      decisionComment: text,
      termsHash: "hash",
    });
    const [task] = await db
      .insert(t.tasks)
      .values({ workspaceId, candidateId, title: text, description: text, ownerId: userId, createdById: userId })
      .returning();
    await db.insert(t.tasks).values({
      workspaceId,
      interviewId,
      title: `${text} by interview`,
      ownerId: userId,
      createdById: userId,
    });
    await db.insert(t.documentRequests).values({
      ...own,
      applicationId,
      title: text,
      instructions: text,
      reviewNote: text,
    });
    await db.insert(t.candidateTags).values({ ...own, label: text });
    await db.insert(t.candidateReferrals).values({ ...own, referredById: userId, createdById: userId, note: text });
    await db.insert(t.poolEntries).values({ ...own, addedById: userId, reason: text, removedAt: LONG_AGO });
    await db.insert(t.savedSignatures).values({
      workspaceId,
      ownerType: "candidate",
      ownerId: candidateId,
      storageKey: `workspaces/${workspaceId}/signatures/${word}.png`,
      mimeType: "image/png",
      sizeBytes: 1,
      checksum: "x",
    });

    // Notifications and the timeline.
    await db.insert(t.notifications).values([
      { workspaceId, userId, type: "task.assigned", title: `New task: ${text}`, href: "/dashboard/tasks" },
      { workspaceId, userId, type: "candidate.mentioned", title: text, href: `/dashboard/candidates/${candidateId}` },
    ]);
    await db.insert(t.activityEvents).values([
      { workspaceId, entityType: "candidate", entityId: candidateId, type: "note.added", metadata: { noteId: note!.id, preview: text } },
      { workspaceId, entityType: "application", entityId: applicationId, type: "offer.approval_approved", metadata: { title: text, comment: text } },
      { workspaceId, entityType: "application", entityId: applicationId, type: "interview.reschedule_requested", metadata: { interviewId, note: text } },
    ]);

    // AI chat, receipts and stored API results.
    const [conversation] = await db
      .insert(t.aiConversations)
      .values({ workspaceId, userId, title: text })
      .returning();
    await db.insert(t.aiConversationCandidates).values({ conversationId: conversation!.id, candidateId });
    await db.insert(t.aiMessages).values({ workspaceId, conversationId: conversation!.id, role: "user", parts: [json] });
    await db.insert(t.aiActionReceipts).values({
      workspaceId,
      actionId: randomUUID(),
      toolName: "add_note",
      requestHash: "x",
      status: "completed",
      result: { noteId: note!.id, text },
      expiresAt: LONG_AGO,
    });
    const [apiKey] = await db
      .insert(t.apiKeys)
      .values({ workspaceId, name: "k", type: "secret", environment: "live", prefix: "p", last4: "0000", hashedKey: randomUUID(), scopes: [] })
      .returning();
    await db.insert(t.apiIdempotencyKeys).values({
      workspaceId,
      apiKeyId: apiKey!.id,
      method: "POST",
      path: "/notes",
      idempotencyKey: randomUUID(),
      requestHash: "x",
      status: "completed",
      responseBody: { candidateId, text },
      expiresAt: LONG_AGO,
    });
    await db.insert(t.mailIdempotencyKeys).values({
      workspaceId,
      idempotencyKey: randomUUID(),
      messageId: randomUUID(),
      candidateId,
      status: "sent",
      payloadHash: "x",
      error: text,
    });

    // Correspondence, application answers and delivery queues.
    const [question] = await db
      .insert(t.applicationQuestions)
      .values({ workspaceId, jobId: f.jobId, key: randomUUID(), label: "Why", type: "long_text", order: 1 })
      .returning();
    await db.insert(t.applicationAnswers).values({ workspaceId, applicationId, questionId: question!.id, answer: text });
    await db.insert(t.candidateMessages).values({ ...own, applicationId, toEmail: email, subject: text, body: text });
    const [thread] = await db
      .insert(t.mailThreads)
      .values({ workspaceId, source: "smtp", subject: text, normalizedSubject: text, participantEmail: email, candidateId })
      .returning();
    await db.insert(t.mailMessages).values({ workspaceId, threadId: thread!.id, candidateId, direction: "inbound", fromEmail: email, subject: text, textBody: text });
    await db.insert(t.candidatePortalNotifications).values({ ...own, type: "message", title: text });
    await db.insert(t.emailOutbox).values({ workspaceId, kind: "pipeline.rejected", status: "sent", payload: { applicationId, text } });
    const [endpoint] = await db
      .insert(t.webhookEndpoints)
      .values({ workspaceId, url: "https://hooks.example.test", secretCiphertext: "x", secretIv: "x", secretTag: "x" })
      .returning();
    const [delivery] = await db
      .insert(t.webhookDeliveries)
      .values({ workspaceId, endpointId: endpoint!.id, event: "scorecard.created", status: "success", payload: { candidateId, text }, lastError: text })
      .returning();
    await db.insert(t.webhookDeliveryAttempts).values({ workspaceId, deliveryId: delivery!.id, attempt: 1, status: "failed", responseBody: text, error: text, startedAt: LONG_AGO, finishedAt: LONG_AGO });
    await db.insert(t.slackDeliveries).values({ workspaceId, event: "interview.scheduled", channelId: "c", status: "success", payload: { interviewId, text } });
    await db.insert(t.domainEventOutbox).values({
      workspaceId,
      eventName: "note.added",
      eventVersion: 1,
      schemaVersion: 1,
      aggregateType: "candidate",
      aggregateId: candidateId,
      payload: json,
      publishedAt: LONG_AGO,
      automationsDispatchedAt: LONG_AGO,
    });
    await db.insert(t.automationAiJobs).values({ workspaceId, actorId: userId, kind: "simulation", status: "succeeded", input: { applicationId, text }, result: json, error: text });
    await db.insert(t.automationAiProposals).values({
      workspaceId,
      actorId: userId,
      name: "Follow up",
      graph: {},
      layout: {},
      simulation: { applicationId, text },
      expiresAt: LONG_AGO,
    });

    // Automations: a finished run and one still waiting.
    const [workflow] = await db
      .insert(t.workflowDefinitions)
      .values({ workspaceId, name: "Follow up", triggerEvent: "application.rejected", trigger: {}, conditions: [], actions: [], createdById: userId })
      .returning();
    const [hook] = await db
      .insert(t.workflowWebhookEndpoints)
      .values({ workspaceId, workflowId: workflow!.id, name: "Inbound", tokenHash: randomUUID(), secretCiphertext: "x", secretIv: "x", secretTag: "x", payloadSchema: {}, createdById: userId })
      .returning();
    await db.insert(t.workflowWebhookReceipts).values({
      workspaceId,
      endpointId: hook!.id,
      externalEventId: email,
      eventId: randomUUID(),
      payloadHash: randomUUID(),
      receivedAt: LONG_AGO,
    });

    const runIds: string[] = [];
    for (const status of ["succeeded", "running"] as const) {
      const [run] = await db
        .insert(t.workflowRuns)
        .values({
          workspaceId,
          workflowId: workflow!.id,
          triggerEvent: "application.rejected",
          triggerPayload: { applicationId, text },
          contextSnapshot: json,
          conditionResult: json,
          error: text,
          status,
          nextAttemptAt: LATER,
          updatedAt: LONG_AGO,
        })
        .returning();
      const runId = run!.id;
      runIds.push(runId);
      const [execution] = await db
        .insert(t.workflowNodeExecutions)
        .values({
          workspaceId,
          runId,
          nodeId: "n",
          status: status === "running" ? "waiting" : "succeeded",
          inputSnapshot: json,
          output: json,
          errorDetails: json,
          effectKey: randomUUID(),
        })
        .returning();
      await db.insert(t.workflowNodeAttempts).values({
        workspaceId,
        executionId: execution!.id,
        attemptNo: 1,
        fenceToken: 1,
        status: "failed",
        errorDetails: json,
      });
      await db.insert(t.workflowRunSteps).values({ workspaceId, runId, actionType: "note", actionInput: json, result: json });
      await db.insert(t.workflowActionEffects).values({ workspaceId, runId, stepIndex: 0, effectKey: randomUUID(), result: json, error: text });
    }

    // Kept on purpose.
    await db.insert(t.consentRecords).values({ ...own, consentType: "data_processing", consentText: text, granted: true, userAgent: text });
    await db.insert(t.dsarRequests).values({ ...own, type: "export", notes: text });
    await db.insert(t.auditLogs).values({ workspaceId, action: "candidate.updated", resourceId: candidateId, metadata: json });
    await db.insert(t.emailSuppressions).values({ workspaceId, email, reason: "manual", detail: text });
    const [envelope] = await db
      .insert(t.signatureEnvelopes)
      .values({ workspaceId, provider: "native", providerEnvelopeId: randomUUID(), subject: text, message: text, voidReason: text, documentName: text, offerId })
      .returning();
    await db.insert(t.signatureRecipients).values({ workspaceId, envelopeId: envelope!.id, providerRecipientId: "1", email, name: word, declinedReason: text });
    await db.insert(t.signatureEvents).values({ workspaceId, envelopeId: envelope!.id, eventKey: randomUUID(), eventType: "sent", payload: json });
    await db.insert(t.signatureEvidenceEvents).values({ workspaceId, envelopeId: envelope!.id, eventType: "sent", payload: json, currentHash: randomUUID() });

    if (options.files) {
      await db.insert(t.candidateFiles).values({ ...own, fileName: text, fileUrl: `/x/${word}`, parsedSummary: text, parsedSkills: [text] });
      const [document] = await db
        .insert(t.documents)
        .values({ workspaceId, name: text, originalName: text, mimeType: "application/pdf", sizeBytes: 1, checksum: "x", storageKey: `workspaces/${workspaceId}/documents/${word}` })
        .returning();
      await db.insert(t.documentAssociations).values({ workspaceId, documentId: document!.id, targetType: "candidate", targetId: candidateId });
      const signedKey = `workspaces/${workspaceId}/documents/signed-${word}`;
      const [signed] = await db
        .insert(t.documents)
        .values({
          workspaceId,
          name: `${word} contract`,
          originalName: `${word} contract.pdf`,
          mimeType: "application/pdf",
          sizeBytes: 1,
          checksum: "y",
          storageKey: signedKey,
          signatureStatus: "signed",
          manualSignedById: userId,
          manualSignedAt: LONG_AGO,
          manualSignatureNote: text,
        })
        .returning();
      await db.insert(t.documentAssociations).values({ workspaceId, documentId: signed!.id, targetType: "candidate", targetId: candidateId });
      await db.insert(t.documentVersions).values({ workspaceId, documentId: signed!.id, versionNumber: 1, storageKey: signedKey, sizeBytes: 1, checksum: "y" });
      await db.insert(t.signatureArtifacts).values({
        workspaceId,
        envelopeId: envelope!.id,
        documentId: signed!.id,
        kind: "completion_certificate",
        storageKey: `workspaces/${workspaceId}/documents/certificate-${word}`,
        mimeType: "application/pdf",
        sizeBytes: 1,
        checksum: "y",
      });
      await db.insert(t.activityEvents).values({ workspaceId, entityType: "document", entityId: document!.id, type: "document.signature_voided", metadata: { reason: text, name: text } });
    }

    return { candidateId, applicationId, noteId: note!.id, interviewId, scorecardId: scorecard!.id, offerId, taskId: task!.id, runIds };
  }

  async function facts(candidateId: string) {
    const [application] = await db.select().from(t.applications).where(eq(t.applications.candidateId, candidateId));
    const [scorecard] = await db.select().from(t.scorecards).where(eq(t.scorecards.candidateId, candidateId));
    const [note] = await db.select().from(t.candidateNotes).where(eq(t.candidateNotes.candidateId, candidateId));
    const [offer] = await db.select().from(t.offers).where(eq(t.offers.candidateId, candidateId));
    const [interview] = await db.select().from(t.interviews).where(eq(t.interviews.candidateId, candidateId));
    return { application: application!, scorecard: scorecard!, note: note!, offer: offer!, interview: interview! };
  }

  async function expectMetrics(candidateId: string, userId: string, word: string) {
    const after = await facts(candidateId);
    expect(after.scorecard).toMatchObject({
      rating: "strong",
      authorId: userId,
      comment: null,
      criteria: [{ label: `${word} wrote this`, score: 4, weight: 0.5 }, { label: `${word} wrote this` }],
    });
    expect(after.note).toMatchObject({ body: "Redacted", mentions: [], authorId: userId });
    expect(after.offer).toMatchObject({
      status: "declined",
      salaryAmount: 1000,
      equity: `${word} wrote this`,
      declineReasonCode: "other",
    });
    expect(after.interview).toMatchObject({ status: "completed", scheduledAt: LONG_AGO });
    expect(after.application).toMatchObject({ status: "rejected", rejectionReasonCode: "other", source: "linkedin" });
    for (const row of [after.scorecard, after.note, after.offer, after.interview, after.application]) {
      expect(row.updatedAt.getTime()).toBe(LONG_AGO.getTime());
    }
  }

  async function expectRuns(runIds: string[]) {
    const runs = await Promise.all(
      runIds.map(async (id) => (await db.select().from(t.workflowRuns).where(eq(t.workflowRuns.id, id)))[0]!),
    );
    expect(runs.map((run) => run.status)).toEqual(["succeeded", "cancelled"]);
  }

  it("leaves the words only where they are evidence, and touches nobody else", async () => {
    const word = `canary${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const other = `bystander${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const mine = await seed(fx, word, { files: true });
    const neighbour = await seed(fx, other, { files: true });
    await seed(elsewhere, `${other}x`, { files: true });

    const bystanders = () => rowsMentioning([other, neighbour.candidateId, elsewhere.workspaceId]);
    const before = await bystanders();
    const seeded = await columnsHolding(word);
    // Every seeded column is assigned to exactly one group, so none goes unexplained.
    expect(seeded).toEqual(
      [...ASSESSMENT, ...EXTENDED, ...EARLIER_COVERAGE, ...FILES, ...Object.keys(RETAINED)].sort(),
    );

    // As the cron does: one search for the batch, then each candidate on its own.
    const found = await findCandidatePayloads(
      [mine, neighbour].map(({ candidateId }) => ({ candidateId, workspaceId: fx.workspaceId })),
    );
    expect(found.get(mine.candidateId)!.workflowRuns.sort()).toEqual([...mine.runIds].sort());
    expect(
      await anonymizeCandidateForRetention(mine.candidateId, fx.workspaceId, 12, found.get(mine.candidateId)),
    ).toBe("anonymized");

    const left = await columnsHolding(word);
    expect({ unexplained: left.filter((c) => !(c in RETAINED)), missing: Object.keys(RETAINED).filter((c) => !left.includes(c)) }).toEqual({ unexplained: [], missing: [] });
    expect(await bystanders()).toEqual(before);
    await expectMetrics(mine.candidateId, fx.userId, word);
    await expectRuns(mine.runIds);
    expect(storageDelete).toHaveBeenCalledWith(`workspaces/${fx.workspaceId}/signatures/${word}.png`);

    // The second pass only marks the candidate done; running it again changes nothing at all.
    expect(await cleanAnonymizedCandidate(mine.candidateId, fx.workspaceId)).toBe("cleaned");
    const settled = await rowsMentioning([fx.workspaceId]);
    expect(await cleanAnonymizedCandidate(mine.candidateId, fx.workspaceId)).toBe("cleaned");
    expect(await rowsMentioning([fx.workspaceId])).toEqual(settled);
  });

  /** What version 2 left behind: the profile redacted, the team's words intact. */
  async function anonymizedByVersion2(word: string) {
    const seeded = await seed(fx, word, { files: false });
    await db
      .update(t.candidates)
      .set({
        firstName: "Redacted",
        lastName: "Candidate",
        email: `redacted+${seeded.candidateId}@anonymized.invalid`,
        phone: null,
        address: null,
        location: null,
        linkedinUrl: null,
        githubUrl: null,
        websiteUrl: null,
        avatarUrl: null,
        headline: null,
        summary: null,
        skills: [],
        educationEntries: [],
        experienceEntries: [],
        anonymizedAt: LONG_AGO,
      })
      .where(eq(t.candidates.id, seeded.candidateId));
    await db.insert(t.activityEvents).values({
      workspaceId: fx.workspaceId,
      entityType: "candidate",
      entityId: seeded.candidateId,
      type: "candidate.anonymized",
      metadata: { reason: "data_retention", redactionVersion: 2 },
    });
    return seeded;
  }

  const pending = async () => (await findAnonymizedCandidatesToClean(1000)).map((row) => row.id);

  it("cleans a version 2 anonymization once, with retention since turned off", async () => {
    const word = `upgrade${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const seeded = await anonymizedByVersion2(word);
    // A document version 2 already deleted; its signer's words are still on the timeline.
    const documentId = randomUUID();
    await db.insert(t.activityEvents).values([
      { workspaceId: fx.workspaceId, entityType: "candidate", entityId: seeded.candidateId, type: "document.submitted", metadata: { documentId, title: `${word} passport` } },
      { workspaceId: fx.workspaceId, entityType: "document", entityId: documentId, type: "document.signature_changed", metadata: { status: "declined", reason: `${word} said no` } },
    ]);
    await db
      .insert(t.workspaceSettings)
      .values({ organizationId: fx.workspaceId, dataRetentionEnabled: false })
      .onConflictDoUpdate({ target: t.workspaceSettings.organizationId, set: { dataRetentionEnabled: false } });

    expect(await pending()).toContain(seeded.candidateId);
    expect(await cleanAnonymizedCandidate(seeded.candidateId, fx.workspaceId)).toBe("cleaned");
    // The address they signed and suppressed with is evidence, like the rest.
    expect((await columnsHolding(word)).filter((column) => !(column in RETAINED))).toEqual([]);
    await expectMetrics(seeded.candidateId, fx.userId, word);
    await expectRuns(seeded.runIds);
    expect(await pending()).not.toContain(seeded.candidateId);
  });

  it("does not clean a candidate that is not anonymized, has an open or hired application, or is on legal hold", async () => {
    const words = ["live", "active", "hired", "held"].map((name) => `${name}${randomUUID().replaceAll("-", "").slice(0, 10)}`);
    const live = await seed(fx, words[0]!, { files: false });
    const active = await anonymizedByVersion2(words[1]!);
    const hired = await anonymizedByVersion2(words[2]!);
    const held = await anonymizedByVersion2(words[3]!);
    await db.update(t.applications).set({ status: "active" }).where(eq(t.applications.id, active.applicationId));
    await db.update(t.applications).set({ status: "hired" }).where(eq(t.applications.id, hired.applicationId));
    const [document] = await db
      .insert(t.documents)
      .values({ workspaceId: fx.workspaceId, name: "Held", originalName: "held.pdf", mimeType: "application/pdf", sizeBytes: 1, checksum: "x", storageKey: "held" })
      .returning();
    await db.insert(t.documentAssociations).values({ workspaceId: fx.workspaceId, documentId: document!.id, targetType: "application", targetId: held.applicationId });
    const [hold] = await db.insert(t.documentLegalHolds).values({ workspaceId: fx.workspaceId, documentId: document!.id, reason: "dispute" }).returning();

    try {
      const all = [live, active, hired, held];
      const waiting = await pending();
      const before = await rowsMentioning(words);
      for (const row of all) {
        expect(waiting).not.toContain(row.candidateId);
        expect(await cleanAnonymizedCandidate(row.candidateId, fx.workspaceId)).toBe("failed");
      }
      expect(await rowsMentioning(words)).toEqual(before);
      expect(storageDelete).not.toHaveBeenCalled();
    } finally {
      await db.delete(t.documentLegalHolds).where(eq(t.documentLegalHolds.id, hold!.id));
    }
  });
});
