import "server-only";

import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";

import {
  activityEvents,
  aiEvaluations,
  aiEvaluationRevisions,
  applicationAnswers,
  applicationQuestions,
  applications,
  candidateFiles,
  candidates,
  consentRecords,
  db,
  dsarRequests,
  evaluationCriterionResults,
  jobs,
  mailMessages,
  signatureRecipients,
} from "@harly/db";
import { neutralizeSpreadsheetFormula } from "@/lib/csv";
import { isMailOfCandidate } from "@/features/portal/mail-visibility";
import { candidateMailAddresses } from "@/features/portal/own-addresses";
import { asCandidateSees } from "@/features/portal/rejection-visibility";

export type CandidateExportFormat = "json" | "csv";

type JsonRecord = Record<string, unknown>;

function valueOrNull(value: unknown) {
  return value === undefined ? null : value;
}

/** Columns read to decide what is theirs, which are not part of the copy. */
const without = (row: JsonRecord, keys: string[]) =>
  Object.fromEntries(Object.entries(row).filter(([key]) => !keys.includes(key)));

/**
 * Addresses they used besides the profile and application ones: those their
 * offers were sent to for signature, and those they signed in to the portal with
 * to download their data.
 */
async function earlierAddresses(input: { candidateId: string; workspaceId: string }) {
  const [signers, downloads] = await Promise.all([
    db
      .select({ email: signatureRecipients.email })
      .from(signatureRecipients)
      .where(
        and(
          eq(signatureRecipients.workspaceId, input.workspaceId),
          eq(signatureRecipients.clientUserId, input.candidateId),
        ),
      ),
    db
      .select({ email: dsarRequests.requestedBy })
      .from(dsarRequests)
      .where(
        and(
          eq(dsarRequests.workspaceId, input.workspaceId),
          eq(dsarRequests.candidateId, input.candidateId),
          eq(dsarRequests.processedBy, "candidate-self-service"),
        ),
      ),
  ]);
  return [...signers, ...downloads].map((row) => row.email);
}

/**
 * Files a member attached, from the activity it leaves. The file itself loses
 * its uploader when that account is deleted, and then looks like the candidate's.
 */
async function teamUploads(input: { workspaceId: string; candidateId: string }): Promise<Set<unknown>> {
  const rows = await db
    .select({ fileUrl: sql<string | null>`${activityEvents.metadata}->>'fileUrl'` })
    .from(activityEvents)
    .where(
      and(
        eq(activityEvents.workspaceId, input.workspaceId),
        eq(activityEvents.entityType, "candidate"),
        eq(activityEvents.entityId, input.candidateId),
        eq(activityEvents.type, "file.uploaded"),
      ),
    );
  return new Set(rows.map((row) => row.fileUrl));
}

/**
 * Builds a portable, machine-readable copy of data relating to one candidate.
 * It is the self-service download of the portal, handed over with nobody looking:
 * internal notes, tags, mail between teammates and staff identifiers stay out.
 * A formal access request is answered by a person, from the dashboard and its
 * authorized exports, which keep all of that. Do not reuse this for it.
 */
export async function buildCandidateDataExport(input: {
  candidateId: string;
  workspaceId: string;
}): Promise<JsonRecord | null> {
  const [candidate] = await db
    .select()
    .from(candidates)
    .where(
      and(
        eq(candidates.id, input.candidateId),
        eq(candidates.workspaceId, input.workspaceId),
        isNull(candidates.deletedAt),
      ),
    )
    .limit(1);

  if (!candidate) return null;

  const storedApplications = await db
    .select({
      id: applications.id,
      jobTitle: jobs.title,
      status: applications.status,
      currentStageId: applications.currentStageId,
      source: applications.source,
      coverLetter: applications.coverLetter,
      snapshot: applications.snapshot,
      appliedAt: applications.appliedAt,
      createdAt: applications.createdAt,
      updatedAt: applications.updatedAt,
    })
    .from(applications)
    .innerJoin(
      jobs,
      and(eq(jobs.id, applications.jobId), eq(jobs.workspaceId, input.workspaceId)),
    )
    .where(
      and(
        eq(applications.workspaceId, input.workspaceId),
        eq(applications.candidateId, input.candidateId),
      ),
    )
    .orderBy(desc(applications.appliedAt));
  // The candidate downloads this from the portal: it says what the portal says.
  const candidateApplications = await asCandidateSees(input.workspaceId, storedApplications);

  const applicationIds = candidateApplications.map((application) => application.id);
  const answers = applicationIds.length
    ? await db
        .select({
          applicationId: applicationAnswers.applicationId,
          label: applicationQuestions.label,
          type: applicationQuestions.type,
          askedAs: applicationAnswers.questionLabel,
          askedType: applicationAnswers.questionType,
          answer: applicationAnswers.answer,
        })
        .from(applicationAnswers)
        .innerJoin(
          applicationQuestions,
          eq(applicationQuestions.id, applicationAnswers.questionId),
        )
        .where(
          and(
            eq(applicationAnswers.workspaceId, input.workspaceId),
            inArray(applicationAnswers.applicationId, applicationIds),
          ),
        )
        .orderBy(applicationQuestions.order)
    : [];
  const answersByApplication = new Map<string, JsonRecord[]>();
  for (const answer of answers) {
    const list = answersByApplication.get(answer.applicationId) ?? [];
    list.push({
      label: answer.askedAs ?? answer.label,
      type: answer.askedType ?? answer.type,
      answer: answer.answer,
    });
    answersByApplication.set(answer.applicationId, list);
  }

  const [files, consents, evaluations, evaluationRevisions, evaluationEvidence, messages] = await Promise.all([
    db
      .select({
        fileName: candidateFiles.fileName,
        fileType: candidateFiles.fileType,
        fileSize: candidateFiles.fileSize,
        parsedSummary: candidateFiles.parsedSummary,
        parsedSkills: candidateFiles.parsedSkills,
        parsedEducation: candidateFiles.parsedEducation,
        parsedExperienceYears: candidateFiles.parsedExperienceYears,
        parsedExperience: candidateFiles.parsedExperience,
        parsedEducationItems: candidateFiles.parsedEducationItems,
        createdAt: candidateFiles.createdAt,
        fileUrl: candidateFiles.fileUrl,
        uploadedById: candidateFiles.uploadedById,
      })
      .from(candidateFiles)
      .where(
        and(
          eq(candidateFiles.workspaceId, input.workspaceId),
          eq(candidateFiles.candidateId, input.candidateId),
        ),
      )
      .orderBy(asc(candidateFiles.createdAt)),
    db
      .select({
        type: consentRecords.consentType,
        text: consentRecords.consentText,
        granted: consentRecords.granted,
        withdrawnAt: consentRecords.withdrawnAt,
        createdAt: consentRecords.createdAt,
      })
      .from(consentRecords)
      .where(
        and(
          eq(consentRecords.workspaceId, input.workspaceId),
          eq(consentRecords.candidateId, input.candidateId),
        ),
      )
      .orderBy(asc(consentRecords.createdAt)),
    db
      .select({
        applicationId: aiEvaluations.applicationId,
        source: aiEvaluations.source,
        engine: aiEvaluations.engine,
        engineVersion: aiEvaluations.engineVersion,
        rubricVersion: aiEvaluations.rubricVersion,
        inputHash: aiEvaluations.inputHash,
        outputHash: aiEvaluations.outputHash,
        candidateFactsSnapshot: aiEvaluations.candidateFactsSnapshot,
        skillProfilesSnapshot: aiEvaluations.skillProfilesSnapshot,
        evaluationMetadataSnapshot: aiEvaluations.evaluationMetadataSnapshot,
        criterionDetailsSnapshot: aiEvaluations.criterionDetailsSnapshot,
        impactHighlightsSnapshot: aiEvaluations.impactHighlightsSnapshot,
        evidenceCoverage: aiEvaluations.evidenceCoverage,
        confidence: aiEvaluations.confidence,
        requiresHumanReview: aiEvaluations.requiresHumanReview,
        provider: aiEvaluations.provider,
        modelId: aiEvaluations.modelId,
        score: aiEvaluations.score,
        recommendation: aiEvaluations.recommendation,
        summary: aiEvaluations.summary,
        strengths: aiEvaluations.strengths,
        gaps: aiEvaluations.gaps,
        criteria: aiEvaluations.criteria,
        usedResume: aiEvaluations.usedResume,
        createdAt: aiEvaluations.createdAt,
        updatedAt: aiEvaluations.updatedAt,
      })
      .from(aiEvaluations)
      .where(
        and(
          eq(aiEvaluations.workspaceId, input.workspaceId),
          eq(aiEvaluations.candidateId, input.candidateId),
        ),
      )
      .orderBy(desc(aiEvaluations.updatedAt)),
    applicationIds.length
      ? db
          .select({
            evaluationId: aiEvaluationRevisions.evaluationId,
            applicationId: aiEvaluationRevisions.applicationId,
            revision: aiEvaluationRevisions.revision,
            snapshot: aiEvaluationRevisions.snapshot,
            createdAt: aiEvaluationRevisions.createdAt,
          })
          .from(aiEvaluationRevisions)
          .where(
            and(
              eq(aiEvaluationRevisions.workspaceId, input.workspaceId),
              inArray(aiEvaluationRevisions.applicationId, applicationIds),
            ),
          )
          .orderBy(desc(aiEvaluationRevisions.createdAt))
      : Promise.resolve([]),
    db
      .select({
        evaluationId: evaluationCriterionResults.evaluationId,
        criterionKey: evaluationCriterionResults.criterionKey,
        label: evaluationCriterionResults.label,
        status: evaluationCriterionResults.status,
        score: evaluationCriterionResults.score,
        weight: evaluationCriterionResults.weight,
        evidence: evaluationCriterionResults.evidence,
        evidenceSource: evaluationCriterionResults.evidenceSource,
        confidence: evaluationCriterionResults.confidence,
        missingReason: evaluationCriterionResults.missingReason,
      })
      .from(evaluationCriterionResults)
      .innerJoin(aiEvaluations, eq(aiEvaluations.id, evaluationCriterionResults.evaluationId))
      .where(
        and(
          eq(aiEvaluations.workspaceId, input.workspaceId),
          eq(aiEvaluations.candidateId, input.candidateId),
        ),
      ),
    db
      .select({
        direction: mailMessages.direction,
        messageId: mailMessages.messageId,
        fromEmail: mailMessages.fromEmail,
        toEmails: mailMessages.toEmails,
        subject: mailMessages.subject,
        textBody: mailMessages.textBody,
        receivedAt: mailMessages.receivedAt,
      })
      .from(mailMessages)
      .where(
        and(
          eq(mailMessages.workspaceId, input.workspaceId),
          eq(mailMessages.candidateId, input.candidateId),
        ),
      )
      .orderBy(asc(mailMessages.receivedAt), asc(mailMessages.createdAt), asc(mailMessages.id)),
  ]);

  // Only what the person wrote, sent or received. What teammates wrote to each
  // other or attached is left out and counted, so its existence is not hidden.
  const snapshots = storedApplications.map((row) => (row.snapshot ?? {}) as Record<string, unknown>);
  const { mail: addresses } = await candidateMailAddresses({
    workspaceId: input.workspaceId,
    profile: candidate.email,
    others: [
      ...snapshots.map((snapshot) => (typeof snapshot.email === "string" ? snapshot.email : null)),
      ...(await earlierAddresses(input)),
    ],
  });
  const ownMessages = messages.filter((message) => isMailOfCandidate(message, addresses));
  const resumeUrls = new Set(snapshots.map((snapshot) => snapshot.resumeUrl));
  const ofTeam = await teamUploads(input);
  const ownFiles = files.filter(
    (file) => resumeUrls.has(file.fileUrl) || (file.uploadedById === null && !ofTeam.has(file.fileUrl)),
  );

  return {
    schemaVersion: "1.0",
    exportedAt: new Date().toISOString(),
    candidate: {
      firstName: candidate.firstName,
      lastName: candidate.lastName,
      email: candidate.email,
      phone: valueOrNull(candidate.phone),
      address: valueOrNull(candidate.address),
      location: valueOrNull(candidate.location),
      linkedinUrl: valueOrNull(candidate.linkedinUrl),
      githubUrl: valueOrNull(candidate.githubUrl),
      websiteUrl: valueOrNull(candidate.websiteUrl),
      headline: valueOrNull(candidate.headline),
      summary: valueOrNull(candidate.summary),
      skills: candidate.skills,
      experienceYears: valueOrNull(candidate.experienceYears),
      educationEntries: candidate.educationEntries,
      experienceEntries: candidate.experienceEntries,
      createdAt: candidate.createdAt,
      updatedAt: candidate.updatedAt,
    },
    applications: candidateApplications.map((application) => ({
      ...application,
      // Internal: the portal names a step by what it means, never by its id.
      currentStageId: undefined,
      answers: answersByApplication.get(application.id) ?? [],
    })),
    files: ownFiles.map((file) => without(file, ["fileUrl", "uploadedById"])),
    filesNotIncluded: files.length - ownFiles.length,
    consents,
    aiEvaluations: evaluations,
    aiEvaluationRevisions: evaluationRevisions,
    evaluationEvidence,
    messages: ownMessages.map((message) => without(message, ["messageId"])),
    messagesNotIncluded: messages.length - ownMessages.length,
  };
}

export function candidateExportCsv(exportData: JsonRecord): string {
  const candidate = exportData.candidate as JsonRecord;
  const applications = exportData.applications as JsonRecord[];
  const fields = [
    "firstName", "lastName", "email", "phone", "address", "location",
    "linkedinUrl", "githubUrl", "websiteUrl", "headline", "summary", "skills",
    "experienceYears", "educationEntries", "experienceEntries", "createdAt", "updatedAt",
  ];
  const header = ["recordType", "applicationJobTitle", ...fields];
  const rows = [header, ...applications.map((application) => [
    "candidate-application",
    application.jobTitle,
    ...fields.map((field) => candidate[field]),
  ])];
  if (applications.length === 0) {
    rows.push(["candidate", "", ...fields.map((field) => candidate[field])]);
  }
  return rows.map((row) => row.map(csvCell).join(",")).join("\r\n");
}

function csvCell(value: unknown): string {
  const text = value === null || value === undefined
    ? ""
    : typeof value === "string"
      ? value
      : value instanceof Date
        ? value.toISOString()
        : JSON.stringify(value);
  // Prevent spreadsheet formula execution when the portable CSV is opened.
  const safeText = neutralizeSpreadsheetFormula(text);
  return `"${safeText.replaceAll('"', '""')}"`;
}

export async function recordCompletedCandidateExport(input: {
  candidateId: string;
  workspaceId: string;
  requestedBy: string;
}) {
  const now = new Date();
  await db.insert(dsarRequests).values({
    candidateId: input.candidateId,
    workspaceId: input.workspaceId,
    type: "export",
    status: "completed",
    requestedBy: input.requestedBy,
    processedBy: "candidate-self-service",
    notes: "Self-service authenticated data export.",
    completedAt: now,
    updatedAt: now,
  });
}
