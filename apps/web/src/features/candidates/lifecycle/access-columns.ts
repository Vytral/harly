import { getTableColumns, getTableName } from "drizzle-orm";
import type { AnyPgColumn, PgTable } from "drizzle-orm/pg-core";

/**
 * What the access export reads of each table, column by column. A column that is
 * in neither list fails a test: a new one is decided here before it can leave
 * Harly, or be quietly missing from an export. The workspace id is never read.
 */
export const ACCESS_COLUMNS: Record<string, { include: string; omit: string }> = {
  candidates: {
    include: "id firstName lastName email preferredEmailLocale timezone phone address location linkedinUrl githubUrl websiteUrl headline summary skills experienceYears educationEntries experienceEntries deletedAt anonymizedAt mergedIntoId mergedAt lastActivityAt earliestStartDate noticePeriod interviewAvailability createdAt updatedAt",
    omit: "avatarUrl searchText",
  },
  applications: {
    include: "id candidateId jobId currentStageId pipelineOrder source status coverLetter snapshot appliedAt inboundToken rejectionReasonCode rejectionNote rejectedById rejectedAt ownerId createdAt updatedAt",
    omit: "",
  },
  application_answers: {
    include: "id applicationId questionId answer questionLabel questionType createdAt",
    omit: "",
  },
  application_stage_history: {
    include: "id applicationId fromStageId toStageId movedById createdAt updatedAt",
    omit: "",
  },
  interviews: {
    include: "id applicationId jobId candidateId interviewerId title type mode status scheduledAt durationMins location notes candidateMessage reminderSentAt candidateConfirmedAt rescheduleRequestedAt rescheduleRequestNote source meetLink briefContent bufferBeforeMins bufferAfterMins createdAt updatedAt",
    omit: "workflowEffectId calBookingUid gcalEventId outlookEventId teamsMeetingId zoomMeetingId jitsiRoom",
  },
  interview_participants: {
    include: "id interviewId userId role createdAt",
    omit: "",
  },
  interview_feedback_requests: {
    include: "id interviewId applicationId userId requestedById note dueAt status scorecardId remindedAt reminderCount createdAt updatedAt",
    omit: "",
  },
  offers: {
    include: "id applicationId candidateId jobId status title salaryAmount currency salaryPeriod equity startDate expiresAt notes createdById decidedAt sentAt decisionSource declineReasonCode declineReason supersedesOfferId letterTemplateId approvedAt approvedById lastReminderAt reminderCount expiryWarningSentAt signatureEnvelopeRefId createdAt updatedAt",
    omit: "workflowEffectId letterTermsHash approvedTermsHash esignSubmissionId",
  },
  offer_approvals: {
    include: "id offerId status requestedById requestNote decidedById decisionComment decidedAt createdAt updatedAt",
    omit: "termsHash",
  },
  candidate_notes: {
    include: "id candidateId authorId body mentions createdAt updatedAt",
    omit: "workflowEffectId",
  },
  scorecards: {
    include: "id candidateId applicationId stageId stageName interviewId authorId rating comment criteria rubricId createdAt updatedAt",
    omit: "",
  },
  candidate_tags: {
    include: "id candidateId label createdById createdAt",
    omit: "workflowEffectId",
  },
  tasks: {
    include: "id title description status priority dueDate completedAt deletedAt ownerId candidateId applicationId jobId interviewId createdById kind wakeOn createdAt updatedAt",
    omit: "workflowEffectId",
  },
  candidate_referrals: {
    include: "id candidateId jobId referredById createdById note featured featuredById featuredAt createdAt updatedAt",
    omit: "",
  },
  pool_entries: {
    include: "id candidateId jobId reason source addedById addedAt removedAt createdAt updatedAt",
    omit: "",
  },
  ai_evaluations: {
    include: "id candidateId applicationId jobId rubricId engine engineVersion rubricVersion inputHash outputHash evidenceCoverage confidence requiresHumanReview evaluationStatus rubricSnapshot candidateFactsSnapshot skillProfilesSnapshot evaluationMetadataSnapshot criterionDetailsSnapshot impactHighlightsSnapshot source provider modelId score recommendation summary strengths gaps criteria usedResume generatedById inputWarnings reviewedAt reviewedById reviewedScore createdAt updatedAt",
    omit: "",
  },
  ai_evaluation_revisions: {
    include: "id evaluationId applicationId revision snapshot createdAt",
    omit: "",
  },
  evaluation_criterion_results: {
    include: "id evaluationId criterionKey label status score weight evidence evidenceSource confidence missingReason quoteVerified createdAt updatedAt",
    omit: "",
  },
  evaluation_reviews: {
    include: "id applicationId evaluationId criterionKey action fromStatus toStatus note reviewerId rubricId createdAt",
    omit: "",
  },
  hiring_decisions: {
    include: "id applicationId outcome rationale rejectionReasonCode rubricId snapshot decidedById createdAt",
    omit: "",
  },
  consent_records: {
    include: "id candidateId applicationId consentType consentText granted ipAddress userAgent withdrawnAt createdAt",
    omit: "",
  },
  dsar_requests: {
    include: "id candidateId type status requestedBy processedBy notes blockedReason blockedBy blockedAt reviewDueAt completedAt createdAt updatedAt",
    omit: "",
  },
  activity_events: {
    include: "id actorId entityType entityId type metadata createdAt updatedAt",
    omit: "",
  },
  email_suppressions: {
    include: "id email reason detail createdById createdAt",
    omit: "outboxId",
  },
  signature_envelopes: {
    include: "id provider kind status offerId subject createdById sentAt deliveredAt completedAt declinedAt voidedAt lastEventAt message expirationDays voidReason documentId documentName createdAt updatedAt",
    omit: "providerEnvelopeId workflowEffectId lastEventKey lastReconciledAt nextReconcileAt reconcileLockedUntil reconcileAttempts reconcileError fieldsSnapshot",
  },
  signature_recipients: {
    include: "id envelopeId role email name routingOrder linkExpiresAt status signedAt declinedAt declinedReason invitedAt viewedAt consentAt consentVersion reminderCount lastReminderAt createdAt updatedAt",
    omit: "providerRecipientId clientUserId signingUrl previousTokenHashes",
  },
  signature_events: {
    include: "id eventType generatedAt",
    omit: "envelopeId eventKey retryCount payload processedAt processingError createdAt",
  },
  signature_evidence_events: {
    include: "id envelopeId recipientId eventType occurredAt payload legalHold redactedAt",
    omit: "previousHash currentHash retentionExpiresAt",
  },
  signature_artifacts: {
    include: "id envelopeId documentId kind mimeType sizeBytes certificateVersion createdAt",
    omit: "documentVersionId storageKey checksum metadata",
  },
  email_outbox: {
    include: "id kind status createdAt sendAt sentAt",
    omit: "payload attempts nextRetryAt lastError lockedAt lockedBy dedupeKey providerMessageId actorId candidateId applicationId updatedAt",
  },
  interview_invitations: {
    include: "id applicationId candidateId jobId templateId rules status offeredSlots expiresAt interviewId candidateTimeZone candidateNote noteAt rescheduleCount reminderCount lastRemindedAt effectsCompletedAt closeReason createdById createdAt updatedAt",
    omit: "tokenVersion",
  },
  external_refs: {
    include: "source entity externalId recordType recordId createdAt",
    omit: "runId",
  },
  workflow_run_steps: {
    include: "id actionType result status startedAt finishedAt",
    omit: "runId stepIndex actionInput effectKey retryable attemptCount errorCode",
  },
  workflow_node_executions: {
    include: "id status output startedAt finishedAt createdAt updatedAt",
    omit: "runId nodeId inputSnapshot resolvedPort errorCode errorDetails retryable waitingKind waitingEventName waitingEventCursor waitingResourceId waitingResourceType deadlineAt effectKey",
  },
  workflow_trigger_log: {
    include: "id workflowId triggerEvent reason filterKey applicationId candidateId sourceEventId occurredOn createdAt",
    omit: "",
  },
  candidate_files: {
    include: "id candidateId fileName fileType fileSize parsedSummary parsedSkills parsedEducation parsedExperienceYears parsedExperience parsedEducationItems parsedAt uploadedById createdAt updatedAt",
    omit: "fileUrl contentHash",
  },
  documents: {
    include: "id name originalName mimeType sizeBytes checksum categoryId status signatureStatus signatureProvider signatureEnvelopeRefId manualSignedById manualSignedAt manualSignatureNote expiresAt ownerId createdById legacyCandidateFileId createdAt updatedAt",
    omit: "storageKey signatureEnvelopeId signatureUrl fieldsSnapshot workflowEffectId",
  },
  document_versions: {
    include: "id documentId versionNumber sizeBytes mimeType uploadedById createdAt",
    omit: "storageKey checksum isCurrent",
  },
  document_legal_holds: {
    include: "id documentId reason reference placedById placedAt releasedById releasedAt releaseReason retentionResumedAt retentionResumedById createdAt updatedAt",
    omit: "",
  },
  document_requests: {
    include: "id applicationId packageId candidateId title instructions status dueAt documentId requestedById submittedAt reviewedById reviewedAt reviewNote lastReminderAt createdAt updatedAt",
    omit: "workflowEffectId",
  },
  saved_signatures: {
    include: "id kind mimeType sizeBytes checksum deletedAt createdAt",
    omit: "ownerType ownerId storageKey",
  },
  mail_messages: {
    include: "id threadId candidateId applicationId messageId direction fromEmail toEmails subject textBody htmlBody receivedAt readAt deliveryStatus deliveryDetail createdAt updatedAt",
    omit: "imapUid inReplyTo references",
  },
  mail_attachments: {
    include: "id messageId filename contentType size createdAt updatedAt",
    omit: "storageKey",
  },
  candidate_messages: {
    include: "id candidateId applicationId authorId direction toEmail fromEmail subject body status providerMessageId inReplyTo references readAt createdAt updatedAt",
    omit: "attachments",
  },
  job_alert_subscriptions: {
    include: "id email filters locale confirmedAt lastSentAt createdAt sentJobIds",
    omit: "emailHash",
  },
  application_drafts: {
    include: "id jobId email data locale expiresAt createdAt updatedAt",
    omit: "emailHash resumeKey",
  },
  candidate_requests: {
    include: "id applicationId offerId kind status payload answerNote decidedById decidedAt createdAt updatedAt",
    omit: "",
  },
  talent_consents: {
    include: "id candidateId consentRecordId purpose textVersion textHash locale source grantedAt expiresAt withdrawnAt supersededAt remindedAt createdAt",
    omit: "",
  },
  ai_conversations: {
    include: "id userId candidateId title lastMessageAt createdAt updatedAt",
    omit: "retentionUntil",
  },
  ai_messages: {
    include: "id conversationId role parts createdAt",
    omit: "redactionVersion",
  },
};

export function accessColumns(table: PgTable): Record<string, AnyPgColumn> {
  const decided = ACCESS_COLUMNS[getTableName(table)];
  if (!decided) throw new Error(`No export columns decided for ${getTableName(table)}.`);
  const all = getTableColumns(table) as Record<string, AnyPgColumn>;
  return Object.fromEntries(decided.include.split(" ").map((name) => [name, all[name]!]));
}
