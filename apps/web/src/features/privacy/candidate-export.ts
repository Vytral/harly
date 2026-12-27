import "server-only";

import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";

import {
  applications,
  candidates,
  db,
  dsarRequests,
  jobs,
  signatureRecipients,
  user,
} from "@harly/db";
import { addressesWithOwn } from "@/features/candidates/lifecycle/context";
import { exportDomains } from "@/features/candidates/lifecycle/registry";
import { neutralizeSpreadsheetFormula } from "@/lib/csv";
import { asCandidateSees } from "@/features/portal/rejection-visibility";

export type CandidateExportFormat = "json" | "csv";

type JsonRecord = Record<string, unknown>;

function valueOrNull(value: unknown) {
  return value === undefined ? null : value;
}

/**
 * Addresses they used besides those Harly keys their data by: the ones their
 * offers were sent to for signature, and the ones they signed in to the portal
 * with to download their data. Never a teammate's: mail between teammates must
 * not leave through this download.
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
  const used = [...signers, ...downloads].flatMap((row) => (row.email ? [row.email.toLowerCase()] : []));
  if (used.length === 0) return [];
  const teammates = await db
    .select({ email: sql<string>`lower(${user.email})` })
    .from(user)
    .where(inArray(sql`lower(${user.email})`, used));
  return used.filter((email) => !teammates.some((teammate) => teammate.email === email));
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

  const statusSeen = new Map(candidateApplications.map((row) => [row.id, row.status]));
  const ref = { workspaceId: input.workspaceId, candidateId: input.candidateId };
  const sections = await exportDomains({
    ...ref,
    email: candidate.email,
    addresses: [...(await addressesWithOwn(db, ref)), ...(await earlierAddresses(input))],
    applicationIds: candidateApplications.map((application) => application.id),
    heldApplicationIds: new Set(
      storedApplications
        .filter((row) => statusSeen.get(row.id) !== row.status)
        .map((row) => row.id),
    ),
    applications: candidateApplications,
  });
  const {
    applications: exportedApplications,
    files,
    consents,
    aiEvaluations,
    aiEvaluationRevisions,
    evaluationEvidence,
    messages,
    ...added
  } = sections;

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
      earliestStartDate: valueOrNull(candidate.earliestStartDate),
      noticePeriod: valueOrNull(candidate.noticePeriod),
      interviewAvailability: valueOrNull(candidate.interviewAvailability),
    },
    applications: exportedApplications,
    files,
    consents,
    aiEvaluations,
    aiEvaluationRevisions,
    evaluationEvidence,
    messages,
    ...added,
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
