import "server-only";

import { forgetReadings, unreadableKeyOfFile } from "@/lib/resume/reading-status";
import { importSystemName, shownSourceSql } from "@/features/applications/imported";
import { resumeChangedSince } from "@/features/evaluations/resume-changed";
import { MATERIAL_CHANGED } from "@/lib/evaluation/score-facts";
import { WITHDRAW_REASONS } from "@/features/portal/withdraw-reasons";
import { portalMessagesEnabled } from "@/features/candidate-messages/portal-thread";
import { readVerdictStatus, type Recommendation, type VerdictStatus } from "@/lib/evaluation/projection";
import type { Support } from "@/lib/evaluation/support";
import { shareableEvaluationText } from "@/features/evaluations/shareable-text";
import { hasNoHiredApplication } from "@/features/candidates/lifecycle-sql";

import {
  and,
  desc,
  asc,
  eq,
  inArray,
  isNotNull,
  isNull,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { getLocale, getTranslations } from "@/i18n/server";
import { normalizeTimeZone } from "@/features/reports/window";
import { db, effectiveStageKind } from "@harly/db";
import {
  activityEvents,
  aiEvaluations,
  applicationAnswers,
  applications,
  applicationQuestions,
  candidates,
  candidateFiles,
  rateLimitBuckets,
  candidateNotes,
  candidateReferrals,
  candidateTags,
  candidateMessages,
  documentLegalHolds,
  documents,
  dsarRequests,
  jobs,
  jobStages,
  mailAttachments,
  mailMessages,
  mailUnificationMigrations,
  mailThreads,
  poolEntries,
  scorecards,
  offers,
  signatureEnvelopes,
  user as authUsers,
  workspaceSettings,
} from "@harly/db";
import type {
  CandidateEducationEntry,
  CandidateExperienceEntry,
} from "@harly/db";
import { getWorkspaceContext } from "@/features/workspaces/context";
import {
  actorHasPermission,
  candidateScopeSql,
  isUnrestrictedScope,
  jobScopeSql,
  type WorkspaceSearchActor,
} from "@/features/search/scope";
import { hiddenScoreApplicationIds } from "@/features/evaluations/blind";
import { loadScoreFacts } from "@/features/evaluations/score-facts";
import { loadEvaluationDetails, type EvaluationDetail } from "@/features/evaluations/view";
import { coverageMessageKey, coverageOfCriteria, UNREVIEWED, type CoverageBasis } from "@/lib/evaluation/score-facts";
import { resolveSearchActor } from "@/features/search/workspace-search";
import {
  parseCandidateFilter,
  type CandidateFilter,
  type CandidateSort,
} from "@/features/filters/candidate-filter";
import {
  latestMatchingApplication,
  listCandidateIds,
  listCandidatePage,
  type CandidateTotal,
} from "@/features/filters/candidate-page";
import { listCandidateFacet } from "@/features/filters/facets";
import { applicationJoins, applicationWhere } from "@/features/filters/candidate-sql";
import {
  splitVisibleScorecards,
} from "@/features/scorecards/visibility";
import { getBlindFeedbackMode, owedFeedbackApplicationIds } from "@/features/scorecards/blind-mode";
import { structuredEntries } from "@/features/evaluations/scorecard-entries";
import { loadRubricVersions, loadScorecardEdits } from "@/features/scorecards/history";
import { overSlaSql } from "@/features/pipeline/sla-sql";
import { findDuplicateSuspects } from "@/features/candidates/duplicate-candidates";
import type { DuplicateReason } from "@/features/candidates/duplicate-signals";
import { rejectionReasonLabels } from "@/features/rejection-reasons/data";
import { rejectionReasonLabel } from "@/features/rejection-reasons/shared";
import {
  interviewTypeLabel,
  interviewModeLabel,
} from "@/features/interviews/shared";
import type {
  InterviewType,
  InterviewMode,
} from "@/features/interviews/shared";
import { getMemberPermissions } from "@/features/workspaces/member-permissions";
import { forgetCandidateDeletion, unfinishedDeletions, type UnfinishedDeletion } from "@/features/candidates/deletion-jobs";
import {
  linkedInterviewsOf,
  remainingExternalItems,
  type ExternalItem,
} from "@/features/candidates/external-events";
import { releaseHoldsOfRestored } from "@/features/scheduling/closed";
import { cancelCalendarEvent } from "@/lib/calendar/port";
import { cancelInterviewTeamsMeeting } from "@/lib/outlook/teams-sync";
import { cancelInterviewZoomMeeting } from "@/lib/zoom/sync";
import { cancelInterviewJitsiMeeting } from "@/lib/jitsi/sync";
import { getWorkspaceCalConfig } from "@/lib/cal/config";
import { cancelCalBooking } from "@/lib/cal/client";
import { getWorkspaceEsignConfig } from "@/lib/esign/config";
import { archiveSubmissionIdempotent } from "@/lib/esign/client";
import { eraseStoredFiles } from "@/lib/storage-erase";
import { seesPrivateCriteria } from "@/features/workspaces/connection-view";
import { workspaceStorageKeyFromUrl } from "./lifecycle/storage-key";

export { workspaceStorageKeyFromUrl };
import { addressesWithOwn, candidateDocumentIds } from "./lifecycle/context";
import { eraseDomains, eraseStorageKeys } from "./lifecycle/registry";
import { detachLiftedHolds, redactHoldRecords } from "./retention-holds";
import { holdBlocks } from "./retention-rules";
import { findCandidatePayloads, personOf } from "./retention-copies";
import { CandidateBusyError } from "./retention-team-text";

export type CandidateApplicationStatus =
  | "active"
  | "hired"
  | "rejected"
  | "withdrawn";

/** One application a directory row can act on. */
export type DirectoryApplicationOption = {
  applicationId: string;
  jobTitle: string;
  stageName: string | null;
  status: CandidateApplicationStatus;
  /** An offer on it was accepted, so it may be hired (step gate). */
  hasAcceptedOffer: boolean;
};

export type CandidateListItem = {
  id: string;
  firstName: string;
  lastName: string;
  fullName: string;
  email: string;
  phone: string | null;
  location: string | null;
  avatarUrl: string | null;
  githubUrl: string | null;
  applicationCount: number;
  inPool: boolean;
  hasOpenPrivacyRequest: boolean;
  isReferred: boolean;
  isFeaturedReferral: boolean;
  updatedAt: Date;
  latestApplication: {
    applicationId: string;
    jobId: string;
    jobTitle: string;
    department: string | null;
    currentStageName: string | null;
    status: CandidateApplicationStatus;
    source: string | null;
    appliedAt: Date;
    ownerId: string | null;
    ownerName: string | null;
    /** Active and past the stage's SLA. */
    overSla: boolean;
  } | null;
};

export type CandidateDirectoryFilters = {
  /** A full multi-value filter; replaces the single-value fields below. */
  filter?: CandidateFilter;
  /** Every match up to this many, instead of a page. */
  exportAll?: number;
  query?: string;
  department?: string;
  role?: string;
  stage?: string;
  status?: CandidateApplicationStatus;
  source?: string;
  tag?: string;
  /** Only applications the viewer owns. */
  mine?: boolean;
  /** Only active applications past their stage's SLA. */
  overSla?: boolean;
  sort?: CandidateSort;
  page?: number;
  pageSize?: number;
};

export type CandidateDirectoryPage = {
  rows: (CandidateListItem & {
    tags: string[];
    /**
     * Applications the row's actions can target: those passing the application
     * filters (all of them when none is set), newest first. More than one
     * means the recruiter has to choose before acting.
     */
    applications: DirectoryApplicationOption[];
  })[];
  total: number;
  page: number;
  pageSize: number;
  hasNextPage: boolean;
};

export type CandidateDirectoryRow = CandidateDirectoryPage["rows"][number];

export type CandidateDirectoryScreenPage = {
  rows: CandidateDirectoryRow[];
  /** Touched since the list was opened; may repeat rows already shown. */
  moved: CandidateDirectoryRow[];
  nextCursor: string | null;
  total: CandidateTotal;
};

const DIRECTORY_PAGE_SIZE = 50;
/** Most rows one screen read returns (reloading what "load more" had shown). */
const MAX_DIRECTORY_PAGE = 500;
const EXPORT_CHUNK = 1000;

export type CandidateDirectoryFacets = {
  departments: string[];
  roles: string[];
  stages: string[];
  sources: string[];
  tags: string[];
};

/** A teammate mentioned in a note. `image` is only present on the picker's options. */
export type NoteMention = { userId: string; name: string; image?: string | null };

export type AiEvaluationCriterion = {
  label: string;
  /** Null means unverified / unknown — never coerce to 0 for display. */
  score: number | null;
  evidence: string | null;
  status?: VerdictStatus;
  /** For a disqualifier, `met` means the disqualifying condition applies. */
  disqualifier?: boolean;
  evidenceStrength?: string;
  lastEvidenceDate?: string;
  /** Phase 6 (§22.4): deterministic vs semantic provenance for review badges. */
  matchMethod?: string;
  /** Whether the quote supports the verdict; only with published criteria. */
  support?: Support;
};

export type ImpactHighlightItem = {
  text: string;
  metrics: Array<{ rawText: string; type: string; direction: string }>;
};

export type CandidateAiEvaluationItem = {
  id: string;
  applicationId: string;
  source: "ai" | "rules";
  /** The rules scored it because the monthly AI token limit was reached. */
  aiLimited?: boolean;
  engineVersion: string;
  rubricVersion: string;
  evidenceCoverage: number | null;
  evidenceCoverageBasis: CoverageBasis | null;
  reviewedAt: string | null;
  reviewedByName: string | null;
  reviewedScore: number | null;
  reviewedEvidenceCoverage: number | null;
  /** The evidence view; absent where the caller only needs the headline. */
  detail?: EvaluationDetail;
  confidence: number | null;
  requiresHumanReview: boolean;
  /** The score was retired: the records it was scored on have since been merged. */
  materialChanged: boolean;
  /** A newer resume arrived after this was scored. */
  resumeChanged: boolean;
  provider: string;
  modelId: string;
  score: number | null;
  recommendation: Recommendation;
  summary: string;
  strengths: string[];
  gaps: string[];
  criteria: AiEvaluationCriterion[];
  usedResume: boolean;
  updatedAt: string;
  /** Phase 5 (§13): display-only quantified achievements, never scored. */
  impactHighlights: ImpactHighlightItem[];
};

export type CandidateNoteItem = {
  id: string;
  body: string;
  createdAt: string;
  /** Moves past `createdAt` when the note is edited. */
  updatedAt: string;
  authorId: string;
  authorName: string;
  authorEmail: string;
  /** The author's profile photo, when they set one. */
  authorImage?: string | null;
  mentions: NoteMention[];
};

export type CandidateApplicationAnswerItem = {
  id: string;
  label: string;
  type: string;
  answer: string;
};

export type CandidateActivityItem = {
  id: string;
  applicationId: string | null;
  type: string;
  label: string;
  /** Secondary line, e.g. the internal rejection note. */
  detail?: string | null;
  actorName: string | null;
  /** The actor's profile photo, when they set one. */
  actorImage?: string | null;
  createdAt: Date;
};

export type CandidatePrivacyRequestItem = {
  id: string;
  type: "export" | "erasure";
  status: "pending" | "processing" | "blocked" | "completed" | "denied";
  requestedBy: string | null;
  processedBy: string | null;
  notes: string | null;
  blockedReason: string | null;
  blockedAt: Date | null;
  reviewDueAt: Date | null;
  createdAt: Date;
  completedAt: Date | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function textFromMetadata(value: unknown, key: string) {
  if (!isRecord(value)) {
    return null;
  }

  const entry = value[key];
  return typeof entry === "string" ? entry : null;
}

function candidateWithdrawalLabel(
  metadata: unknown,
  tl: (key: string, values?: Record<string, string>) => string,
) {
  const reason = WITHDRAW_REASONS.find((code) => code === textFromMetadata(metadata, "reasonCode"));
  return reason
    ? tl("withdrewInPortalBecause", { reason: tl(`withdrawReasons.${reason}`) })
    : tl("withdrewInPortal");
}

/** Defensive mapping for the Phase 5 impact snapshot (AI rows carry null). */function toImpactHighlights(value: unknown): ImpactHighlightItem[] {
  if (!Array.isArray(value)) return [];
  const out: ImpactHighlightItem[] = [];
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.text !== "string") continue;
    const metrics: ImpactHighlightItem["metrics"] = [];
    if (Array.isArray(entry.metrics)) {
      for (const metric of entry.metrics) {
        if (!isRecord(metric) || typeof metric.rawText !== "string") continue;
        metrics.push({
          rawText: metric.rawText,
          type: typeof metric.type === "string" ? metric.type : "other",
          direction: typeof metric.direction === "string" ? metric.direction : "unknown",
        });
      }
    }
    if (metrics.length === 0) continue;
    out.push({ text: entry.text, metrics });
  }
  return out.slice(0, 5);
}

/** Rich criterion projection from the persisted audit snapshot (canonical source of truth). */
function criterionDetailsByLabel(value: unknown): Map<string, Pick<AiEvaluationCriterion, "status" | "evidenceStrength" | "lastEvidenceDate" | "matchMethod" | "score" | "evidence" | "label">> {
  const details = new Map<string, Pick<AiEvaluationCriterion, "status" | "evidenceStrength" | "lastEvidenceDate" | "matchMethod" | "score" | "evidence" | "label">>();
  if (!Array.isArray(value)) return details;
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.label !== "string") continue;
    const method = typeof entry.matchMethod === "string"
      ? entry.matchMethod
      : isRecord(entry.evidence) && typeof entry.evidence.method === "string"
        ? entry.evidence.method
        : null;
    const evidenceObj = isRecord(entry.evidence) ? entry.evidence : null;
    const status = typeof entry.status === "string" ? readVerdictStatus(entry.status) : undefined;
    const evidenceStrength = typeof entry.evidenceStrength === "string"
      ? entry.evidenceStrength
      : evidenceObj && typeof evidenceObj.strength === "string"
        ? evidenceObj.strength
        : undefined;
    const lastEvidenceDate = evidenceObj && typeof evidenceObj.lastEvidenceDate === "string"
      ? evidenceObj.lastEvidenceDate
      : undefined;
    // Prefer rawScore from StructuredCriterionResult; fall back to score. Keep null.
    const raw =
      "rawScore" in entry ? entry.rawScore
      : "score" in entry ? entry.score
      : undefined;
    const score =
      typeof raw === "number" && Number.isFinite(raw) ? raw
      : raw === null ? null
      : undefined;
    const evidenceText =
      evidenceObj && typeof evidenceObj.verbatimSnippet === "string"
        ? evidenceObj.verbatimSnippet
        : typeof entry.evidence === "string"
          ? entry.evidence
          : null;
    if (!details.has(entry.label)) {
      details.set(entry.label, {
        label: entry.label,
        status,
        evidenceStrength,
        lastEvidenceDate,
        matchMethod: method ?? undefined,
        // Required field: missing/unknown raw → null (unverified), never undefined.
        score: score === undefined ? null : score,
        evidence: evidenceText,
      });
    }
  }
  return details;
}

/**
 * The caller as a search actor, after requiring `candidates:view`. Every
 * candidate read in this module goes through it, so the permission and the
 * role scope (jobAccess, departments, regions) are applied in one place.
 */
async function requireCandidateReadActor(): Promise<WorkspaceSearchActor> {
  const actor = await resolveSearchActor();
  if (!actorHasPermission(actor, "candidates:view")) {
    throw new Error("You do not have permission to view candidates.");
  }
  return actor;
}

/** Ids of the jobs inside the actor's scope, as a subquery. */
function scopedJobIdsSubquery(actor: WorkspaceSearchActor) {
  return db
    .select({ id: jobs.id })
    .from(jobs)
    .where(
      and(
        eq(jobs.workspaceId, actor.workspaceId),
        isNull(jobs.deletedAt),
        jobScopeSql(actor),
      ),
    );
}

/**
 * Applications the actor may see, as a predicate on `applications.jobId`.
 * Undefined for unrestricted actors. For a restricted actor the subquery holds
 * only the jobs inside their scope, so out-of-scope applications drop out.
 */
function scopedApplicationJobPredicate(actor: WorkspaceSearchActor) {
  if (!jobScopeSql(actor)) return undefined;
  return inArray(applications.jobId, scopedJobIdsSubquery(actor));
}

export async function listCandidates() {
  const actor = await requireCandidateReadActor();
  const workspace = { id: actor.workspaceId };
  const applicationScope = scopedApplicationJobPredicate(actor);

  const rows = await db
    .select({
      candidateId: candidates.id,
      firstName: candidates.firstName,
      lastName: candidates.lastName,
      email: candidates.email,
      phone: candidates.phone,
      location: sql<
        string | null
      >`coalesce(${candidates.address}, ${candidates.location})`,
      avatarUrl: candidates.avatarUrl,
      githubUrl: candidates.githubUrl,
      candidateCreatedAt: candidates.createdAt,
      candidateUpdatedAt: candidates.updatedAt,
      applicationId: applications.id,
      applicationJobId: applications.jobId,
      applicationStatus: applications.status,
      applicationSource: shownSourceSql(),
      appliedAt: applications.appliedAt,
      jobTitle: jobs.title,
      jobDepartment: jobs.department,
      currentStageName: jobStages.name,
    })
    .from(candidates)
    .leftJoin(
      applications,
      and(
        eq(applications.workspaceId, workspace.id),
        eq(applications.candidateId, candidates.id),
      ),
    )
    .leftJoin(
      jobs,
      and(eq(jobs.workspaceId, workspace.id), eq(jobs.id, applications.jobId)),
    )
    .leftJoin(
      jobStages,
      and(
        eq(jobStages.workspaceId, workspace.id),
        eq(jobStages.id, applications.currentStageId),
      ),
    )
    .where(
      and(
        eq(candidates.workspaceId, workspace.id),
        isNull(candidates.deletedAt),
        candidateScopeSql(actor, candidates.id),
        applicationScope
          ? or(isNull(applications.id), applicationScope)
          : undefined,
      ),
    )
    .orderBy(desc(candidates.createdAt), desc(applications.appliedAt));

  const candidateMap = new Map<
    string,
    CandidateListItem & { createdAt: Date; updatedAt: Date }
  >();

  for (const row of rows) {
    const existing = candidateMap.get(row.candidateId);
    const candidate = existing ?? {
      id: row.candidateId,
      firstName: row.firstName,
      lastName: row.lastName,
      fullName: `${row.firstName} ${row.lastName}`,
      email: row.email,
      phone: row.phone,
      location: row.location,
      avatarUrl: row.avatarUrl,
      githubUrl: row.githubUrl,
      applicationCount: 0,
      inPool: false,
      hasOpenPrivacyRequest: false,
      isReferred: false,
      isFeaturedReferral: false,
      latestApplication: null,
      createdAt: row.candidateCreatedAt,
      updatedAt: row.candidateUpdatedAt,
    };

    if (row.applicationId) {
      candidate.applicationCount += 1;

      if (
        row.jobTitle &&
        row.applicationJobId &&
        row.appliedAt &&
        row.applicationStatus &&
        (!candidate.latestApplication ||
          row.appliedAt > candidate.latestApplication.appliedAt)
      ) {
        candidate.latestApplication = {
          applicationId: row.applicationId,
          jobId: row.applicationJobId,
          jobTitle: row.jobTitle,
          department: row.jobDepartment ?? null,
          currentStageName: row.currentStageName,
          status: row.applicationStatus,
          source: row.applicationSource ?? null,
          appliedAt: row.appliedAt,
          // This legacy list does not read ownership or SLA.
          ownerId: null,
          ownerName: null,
          overSla: false,
        };
      }
    }

    candidateMap.set(row.candidateId, candidate);
  }

  // Tags for every candidate in the workspace, grouped by candidate.
  const tagRows = await db
    .select({
      candidateId: candidateTags.candidateId,
      label: candidateTags.label,
    })
    .from(candidateTags)
    .where(eq(candidateTags.workspaceId, workspace.id))
    .orderBy(candidateTags.label);

  const tagsByCandidate = new Map<string, string[]>();
  for (const tag of tagRows) {
    const existing = tagsByCandidate.get(tag.candidateId) ?? [];
    existing.push(tag.label);
    tagsByCandidate.set(tag.candidateId, existing);
  }

  const candidateIds = Array.from(candidateMap.keys());
  const activePoolRows =
    candidateIds.length > 0
      ? await db
          .select({ candidateId: poolEntries.candidateId })
          .from(poolEntries)
          .where(
            and(
              eq(poolEntries.workspaceId, workspace.id),
              isNull(poolEntries.removedAt),
              inArray(poolEntries.candidateId, candidateIds),
            ),
          )
      : [];
  const inPoolIds = new Set(activePoolRows.map((row) => row.candidateId));

  const openPrivacyRows =
    candidateIds.length > 0
      ? await db
          .select({ candidateId: dsarRequests.candidateId })
          .from(dsarRequests)
          .where(
            and(
              eq(dsarRequests.workspaceId, workspace.id),
              inArray(dsarRequests.status, [
                "pending",
                "processing",
                "blocked",
              ]),
              inArray(dsarRequests.candidateId, candidateIds),
            ),
          )
      : [];
  const openPrivacyRequestIds = new Set(
    openPrivacyRows
      .map((row) => row.candidateId)
      .filter((id): id is string => Boolean(id)),
  );

  const referralAggRows =
    candidateIds.length > 0
      ? await db
          .select({
            candidateId: candidateReferrals.candidateId,
            featured: sql<boolean>`bool_or(${candidateReferrals.featured})`,
          })
          .from(candidateReferrals)
          .where(
            and(
              eq(candidateReferrals.workspaceId, workspace.id),
              inArray(candidateReferrals.candidateId, candidateIds),
            ),
          )
          .groupBy(candidateReferrals.candidateId)
      : [];
  const referredIds = new Set(referralAggRows.map((row) => row.candidateId));
  const featuredReferralIds = new Set(
    referralAggRows.filter((row) => row.featured).map((row) => row.candidateId),
  );

  return Array.from(candidateMap.values())
    .sort(
      (first, second) => second.createdAt.getTime() - first.createdAt.getTime(),
    )
    .map((candidate) => ({
      id: candidate.id,
      firstName: candidate.firstName,
      lastName: candidate.lastName,
      fullName: candidate.fullName,
      email: candidate.email,
      phone: candidate.phone,
      location: candidate.location,
      avatarUrl: candidate.avatarUrl,
      githubUrl: candidate.githubUrl,
      updatedAt: candidate.updatedAt,
      applicationCount: candidate.applicationCount,
      inPool: inPoolIds.has(candidate.id),
      hasOpenPrivacyRequest: openPrivacyRequestIds.has(candidate.id),
      isReferred: referredIds.has(candidate.id),
      isFeaturedReferral: featuredReferralIds.has(candidate.id),
      latestApplication: candidate.latestApplication,
      tags: tagsByCandidate.get(candidate.id) ?? [],
    }));
}

/** The rows of the directory for `ids`, in that order. */
async function hydrateDirectoryRows(
  actor: WorkspaceSearchActor,
  filter: CandidateFilter,
  candidateIds: string[],
): Promise<CandidateDirectoryRow[]> {
  if (candidateIds.length === 0) return [];
  const workspace = { id: actor.workspaceId };
  const latestApplication = latestMatchingApplication(actor, filter, "latest_application", candidateIds);
  const applicationCounts = db
    .select({
      candidateId: applications.candidateId,
      value: sql<number>`count(*)::int`.as("value"),
    })
    .from(applications)
    .where(
      and(
        eq(applications.workspaceId, workspace.id),
        inArray(applications.candidateId, candidateIds),
        scopedApplicationJobPredicate(actor),
      ),
    )
    .groupBy(applications.candidateId)
    .as("application_counts");

  const unordered = await db
    .select({
      id: candidates.id,
      firstName: candidates.firstName,
      lastName: candidates.lastName,
      email: candidates.email,
      phone: candidates.phone,
      location: sql<string | null>`coalesce(${candidates.address}, ${candidates.location})`,
      avatarUrl: candidates.avatarUrl,
      githubUrl: candidates.githubUrl,
      updatedAt: candidates.updatedAt,
      applicationCount: sql<number>`coalesce(${applicationCounts.value}, 0)::int`,
      applicationId: latestApplication.id,
      applicationJobId: applications.jobId,
      applicationStatus: applications.status,
      applicationSource: shownSourceSql(),
      appliedAt: applications.appliedAt,
      applicationOwnerId: applications.ownerId,
      applicationOwnerName: authUsers.name,
      applicationOverSla: sql<boolean>`${overSlaSql()}`,
      jobTitle: jobs.title,
      jobDepartment: jobs.department,
      currentStageName: jobStages.name,
    })
    .from(candidates)
    .leftJoin(latestApplication, eq(latestApplication.candidateId, candidates.id))
    .leftJoin(applications, eq(applications.id, latestApplication.id))
    .leftJoin(jobs, applicationJoins(actor).jobs)
    .leftJoin(jobStages, applicationJoins(actor).jobStages)
    .leftJoin(applicationCounts, eq(applicationCounts.candidateId, candidates.id))
    .leftJoin(authUsers, eq(authUsers.id, applications.ownerId))
    .where(and(eq(candidates.workspaceId, workspace.id), inArray(candidates.id, candidateIds)));

  const byId = new Map(unordered.map((row) => [row.id, row]));
  const rows = candidateIds.flatMap((id) => byId.get(id) ?? []);

  const [tagRows, poolRows, privacyRows, referralRows, optionRows] = candidateIds.length
    ? await Promise.all([
        db
          .select({ candidateId: candidateTags.candidateId, label: candidateTags.label })
          .from(candidateTags)
          .where(
            and(eq(candidateTags.workspaceId, workspace.id), inArray(candidateTags.candidateId, candidateIds)),
          )
          .orderBy(asc(candidateTags.label)),
        db
          .select({ candidateId: poolEntries.candidateId })
          .from(poolEntries)
          .where(
            and(
              eq(poolEntries.workspaceId, workspace.id),
              isNull(poolEntries.removedAt),
              inArray(poolEntries.candidateId, candidateIds),
            ),
          ),
        db
          .select({ candidateId: dsarRequests.candidateId })
          .from(dsarRequests)
          .where(
            and(
              eq(dsarRequests.workspaceId, workspace.id),
              inArray(dsarRequests.status, ["pending", "processing", "blocked"]),
              inArray(dsarRequests.candidateId, candidateIds),
            ),
          ),
        db
          .select({
            candidateId: candidateReferrals.candidateId,
            featured: sql<boolean>`bool_or(${candidateReferrals.featured})`,
          })
          .from(candidateReferrals)
          .where(
            and(
              eq(candidateReferrals.workspaceId, workspace.id),
              inArray(candidateReferrals.candidateId, candidateIds),
            ),
          )
          .groupBy(candidateReferrals.candidateId),
        db
          .select({
            candidateId: applications.candidateId,
            applicationId: applications.id,
            jobTitle: jobs.title,
            stageName: jobStages.name,
            status: applications.status,
            hasAcceptedOffer: sql<boolean>`exists (
              select 1 from ${offers}
              where ${offers.workspaceId} = ${workspace.id}
                and ${offers.applicationId} = ${applications.id}
                and ${offers.status} = 'accepted'
            )`,
          })
          .from(applications)
          .innerJoin(
            jobs,
            and(
              eq(jobs.id, applications.jobId),
              eq(jobs.workspaceId, workspace.id),
              isNull(jobs.deletedAt),
            ),
          )
          .leftJoin(
            jobStages,
            and(
              eq(jobStages.id, applications.currentStageId),
              eq(jobStages.workspaceId, workspace.id),
            ),
          )
          .where(
            and(
              applicationWhere(actor, filter),
              inArray(applications.candidateId, candidateIds),
            ),
          )
          .orderBy(desc(applications.appliedAt), desc(applications.id)),
      ])
    : [[], [], [], [], []];

  const tagsByCandidate = new Map<string, string[]>();
  for (const row of tagRows) {
    const list = tagsByCandidate.get(row.candidateId) ?? [];
    list.push(row.label);
    tagsByCandidate.set(row.candidateId, list);
  }
  const poolIds = new Set(poolRows.map((row) => row.candidateId));
  const privacyIds = new Set(
    privacyRows
      .map((row) => row.candidateId)
      .filter((id): id is string => Boolean(id)),
  );
  const optionsByCandidate = new Map<string, DirectoryApplicationOption[]>();
  for (const row of optionRows) {
    const list = optionsByCandidate.get(row.candidateId) ?? [];
    list.push({
      applicationId: row.applicationId,
      jobTitle: row.jobTitle,
      stageName: row.stageName,
      status: row.status,
      hasAcceptedOffer: row.hasAcceptedOffer,
    });
    optionsByCandidate.set(row.candidateId, list);
  }
  const referredIds = new Set(referralRows.map((row) => row.candidateId));
  const featuredReferralIds = new Set(
    referralRows.filter((row) => row.featured).map((row) => row.candidateId),
  );

  return rows.map((row) => ({
      id: row.id,
      firstName: row.firstName,
      lastName: row.lastName,
      fullName: `${row.firstName} ${row.lastName}`,
      email: row.email,
      phone: row.phone,
      location: row.location,
      avatarUrl: row.avatarUrl,
      githubUrl: row.githubUrl,
      applicationCount: row.applicationCount,
      inPool: poolIds.has(row.id),
      hasOpenPrivacyRequest: privacyIds.has(row.id),
      isReferred: referredIds.has(row.id),
      isFeaturedReferral: featuredReferralIds.has(row.id),
      tags: tagsByCandidate.get(row.id) ?? [],
      applications: optionsByCandidate.get(row.id) ?? [],
      latestApplication:
        row.applicationId && row.applicationJobId && row.jobTitle && row.appliedAt && row.applicationStatus
          ? {
              applicationId: row.applicationId,
              jobId: row.applicationJobId,
              jobTitle: row.jobTitle,
              department: row.jobDepartment ?? null,
              currentStageName: row.currentStageName,
              status: row.applicationStatus,
              source: row.applicationSource ?? null,
              appliedAt: row.appliedAt,
              ownerId: row.applicationOwnerId ?? null,
              ownerName: row.applicationOwnerName ?? null,
              overSla: row.applicationOverSla === true,
            }
          : null,
      updatedAt: row.updatedAt,
    }));
}

/** One screenful of the directory: keyset paged, with a capped total. */
export async function listCandidateDirectoryPage(input: {
  filter: CandidateFilter;
  cursor?: string | null;
  limit?: number;
}): Promise<CandidateDirectoryScreenPage> {
  const actor = await requireCandidateReadActor();
  const page = await listCandidatePage(actor, input.filter, {
    cursor: input.cursor,
    limit: Math.min(Math.max(Math.floor(input.limit ?? DIRECTORY_PAGE_SIZE), 10), MAX_DIRECTORY_PAGE),
  });
  const rows = await hydrateDirectoryRows(actor, input.filter, [...page.ids, ...page.movedIds]);
  const moved = new Set(page.movedIds);
  return {
    rows: rows.filter((row) => !moved.has(row.id)),
    moved: rows.filter((row) => moved.has(row.id)),
    nextCursor: page.nextCursor,
    total: page.total,
  };
}

/** The single-value input of the export action and the MCP directory. */
function toCandidateFilter(input: CandidateDirectoryFilters): CandidateFilter {
  if (input.filter) return input.filter;
  return parseCandidateFilter({
    q: input.query,
    dept: input.department,
    role: input.role,
    stage: input.stage,
    status: input.status,
    source: input.source,
    tag: input.tag,
    mine: input.mine ? "1" : undefined,
    stalled: input.overSla ? "1" : undefined,
    sort: input.sort,
  });
}

/**
 * Positional (`page`) reads of the directory for the CSV export and MCP, built
 * from the same filter SQL as the screen. `exportAll` returns every match up to
 * `exportAll` rows in one consistent read, or none when there are more.
 */
export async function listCandidateDirectory(
  input: CandidateDirectoryFilters = {},
): Promise<CandidateDirectoryPage> {
  const actor = await requireCandidateReadActor();
  const filter = toCandidateFilter(input);

  if (input.exportAll !== undefined) {
    const found = await listCandidateIds(actor, filter, { max: input.exportAll + 1 });
    const rows: CandidateDirectoryRow[] = [];
    if (found.length <= input.exportAll) {
      for (let start = 0; start < found.length; start += EXPORT_CHUNK) {
        const ids = found.slice(start, start + EXPORT_CHUNK).map((row) => row.candidateId);
        rows.push(...(await hydrateDirectoryRows(actor, filter, ids)));
      }
    }
    const total =
      found.length <= input.exportAll
        ? found.length
        : (await listCandidatePage(actor, filter, { limit: 1, count: "exact" })).total.value;
    return { rows, total, page: 1, pageSize: rows.length, hasNextPage: false };
  }

  const pageSize = Math.min(Math.max(input.pageSize ?? DIRECTORY_PAGE_SIZE, 10), 100);
  const page = Math.max(Math.floor(input.page ?? 1), 1);
  const found = await listCandidatePage(actor, filter, {
    limit: pageSize,
    offset: (page - 1) * pageSize,
    count: "exact",
  });
  return {
    rows: await hydrateDirectoryRows(actor, filter, found.ids),
    total: found.total.value,
    page,
    pageSize,
    hasNextPage: page * pageSize < found.total.value,
  };
}

export async function listCandidateDirectoryFacets(): Promise<CandidateDirectoryFacets> {
  const actor = await requireCandidateReadActor();
  const [departments, roles, stages, sources, tags] = await Promise.all(
    (["dept", "role", "stage", "source", "tag"] as const).map(async (key) =>
      (await listCandidateFacet(actor, key)).map((option) => option.value),
    ),
  );
  return {
    departments: departments!,
    roles: roles!,
    stages: stages!,
    sources: sources!,
    tags: tags!,
  };
}

/** The jobs, among `jobIds`, that a restricted actor's job scope lets it see. */
async function jobIdsInScope(
  actor: WorkspaceSearchActor,
  jobIds: readonly string[],
): Promise<Set<string>> {
  const unique = [...new Set(jobIds)];
  if (unique.length === 0) return new Set();
  const rows = await db
    .select({ id: jobs.id })
    .from(jobs)
    .where(
      and(
        eq(jobs.workspaceId, actor.workspaceId),
        inArray(jobs.id, unique),
        isNull(jobs.deletedAt),
        jobScopeSql(actor),
      ),
    );
  return new Set(rows.map((row) => row.id));
}

export async function getCandidateProfile(candidateId: string) {
  const { organization: workspace } = await getWorkspaceContext();
  const actor = await resolveSearchActor();
  // A restricted actor sees a candidate only through applications on in-scope
  // jobs, the same rule as the directory. Their profile carries only those
  // applications and the rows tied to them.
  const restricted = !isUnrestrictedScope(actor.scope);

  const [candidate] = await db
    .select()
    .from(candidates)
    .where(
      and(
        eq(candidates.workspaceId, workspace.id),
        eq(candidates.id, candidateId),
      ),
    )
    .limit(1);

  if (!candidate) {
    return null;
  }

  const educationEntries = Array.isArray(candidate.educationEntries)
    ? (candidate.educationEntries as CandidateEducationEntry[])
    : [];
  const experienceEntries = Array.isArray(candidate.experienceEntries)
    ? (candidate.experienceEntries as CandidateExperienceEntry[])
    : [];

  const candidateApplications = await db
    .select({
      id: applications.id,
      workspaceId: applications.workspaceId,
      jobId: applications.jobId,
      jobTitle: jobs.title,
      jobDeletedAt: jobs.deletedAt,
      currentStageId: applications.currentStageId,
      currentStageName: jobStages.name,
      storedStageKind: jobStages.kind,
      status: applications.status,
      appliedAt: applications.appliedAt,
      source: shownSourceSql(),
      rejectionReasonCode: applications.rejectionReasonCode,
      rejectionNote: applications.rejectionNote,
      rejectedAt: applications.rejectedAt,
      ownerId: applications.ownerId,
      ownerName: authUsers.name,
      ownerImage: authUsers.image,
    })
    .from(applications)
    .innerJoin(
      jobs,
      and(
        eq(jobs.workspaceId, workspace.id),
        eq(jobs.id, applications.jobId),
        jobScopeSql(actor),
      ),
    )
    .leftJoin(authUsers, eq(authUsers.id, applications.ownerId))
    .leftJoin(
      jobStages,
      and(
        eq(jobStages.workspaceId, workspace.id),
        eq(jobStages.id, applications.currentStageId),
      ),
    )
    .where(
      and(
        eq(applications.workspaceId, workspace.id),
        eq(applications.candidateId, candidate.id),
      ),
    )
    .orderBy(desc(applications.appliedAt));

  if (restricted && candidateApplications.length === 0) {
    // No in-scope application: only a candidate this user created stays visible.
    const [visible] = await db
      .select({ id: candidates.id })
      .from(candidates)
      .where(and(eq(candidates.id, candidate.id), candidateScopeSql(actor, candidates.id)))
      .limit(1);
    if (!visible) return null;
  }
  const scopedApplicationIds = new Set(candidateApplications.map((application) => application.id));
  const reasonLabels = candidateApplications.some(
    (application) => application.status === "rejected" && application.rejectionReasonCode,
  )
    ? await rejectionReasonLabels(workspace.id)
    : new Map<string, string>();
  // Rows tied to an application are kept only when that application is in the
  // profile; candidate-level rows (no application) are kept as before.
  const inProfileScope = (applicationId: string | null) =>
    !restricted || applicationId === null || scopedApplicationIds.has(applicationId);

  const applicationIdsForAnswers = candidateApplications.map(
    (application) => application.id,
  );
  const answerRows =
    applicationIdsForAnswers.length > 0
      ? await db
          .select({
            id: applicationAnswers.id,
            applicationId: applicationAnswers.applicationId,
            // What the candidate was asked then, not the question's current wording.
            label: applicationQuestions.label,
            type: applicationQuestions.type,
            askedAs: applicationAnswers.questionLabel,
            askedType: applicationAnswers.questionType,
            answer: applicationAnswers.answer,
            order: applicationQuestions.order,
          })
          .from(applicationAnswers)
          .innerJoin(
            applicationQuestions,
            and(
              eq(applicationQuestions.workspaceId, workspace.id),
              eq(applicationQuestions.id, applicationAnswers.questionId),
            ),
          )
          .where(
            and(
              eq(applicationAnswers.workspaceId, workspace.id),
              inArray(
                applicationAnswers.applicationId,
                applicationIdsForAnswers,
              ),
            ),
          )
          .orderBy(applicationQuestions.order)
      : [];
  const answersByApplication = new Map<
    string,
    CandidateApplicationAnswerItem[]
  >();

  for (const answer of answerRows) {
    const existing = answersByApplication.get(answer.applicationId) ?? [];
    existing.push({
      id: answer.id,
      // What the candidate was asked then, not the question's current wording.
      label: answer.askedAs ?? answer.label,
      type: answer.askedType ?? answer.type,
      answer: answer.answer,
    });
    answersByApplication.set(answer.applicationId, existing);
  }

  const notes = await db
    .select({
      id: candidateNotes.id,
      body: candidateNotes.body,
      createdAt: candidateNotes.createdAt,
      updatedAt: candidateNotes.updatedAt,
      authorId: candidateNotes.authorId,
      authorName: authUsers.name,
      authorEmail: authUsers.email,
      authorImage: authUsers.image,
      mentions: candidateNotes.mentions,
    })
    .from(candidateNotes)
    .innerJoin(authUsers, eq(authUsers.id, candidateNotes.authorId))
    .where(
      and(
        eq(candidateNotes.workspaceId, workspace.id),
        eq(candidateNotes.candidateId, candidate.id),
      ),
    )
    .orderBy(desc(candidateNotes.createdAt));

  const files = await db
    .select({
      id: candidateFiles.id,
      fileName: candidateFiles.fileName,
      fileUrl: candidateFiles.fileUrl,
      fileType: candidateFiles.fileType,
      fileSize: candidateFiles.fileSize,
      contentHash: candidateFiles.contentHash,
      parsedSummary: candidateFiles.parsedSummary,
      parsedSkills: candidateFiles.parsedSkills,
      parsedEducation: candidateFiles.parsedEducation,
      parsedExperienceYears: candidateFiles.parsedExperienceYears,
      parsedExperience: candidateFiles.parsedExperience,
      parsedEducationItems: candidateFiles.parsedEducationItems,
      parsedAt: candidateFiles.parsedAt,
      createdAt: candidateFiles.createdAt,
      readingStatus: rateLimitBuckets.count,
      uploadedByName: authUsers.name,
      uploadedByEmail: authUsers.email,
    })
    .from(candidateFiles)
    .leftJoin(authUsers, eq(authUsers.id, candidateFiles.uploadedById))
    .leftJoin(rateLimitBuckets, eq(rateLimitBuckets.key, unreadableKeyOfFile))
    .where(
      and(
        eq(candidateFiles.workspaceId, workspace.id),
        eq(candidateFiles.candidateId, candidate.id),
      ),
    )
    .orderBy(desc(candidateFiles.createdAt));

  const scorecardRows = await db
    .select({
      id: scorecards.id,
      applicationId: scorecards.applicationId,
      rating: scorecards.rating,
      comment: scorecards.comment,
      stageName: scorecards.stageName,
      interviewId: scorecards.interviewId,
      authorId: scorecards.authorId,
      criteria: scorecards.criteria,
      rubricId: scorecards.rubricId,
      authorName: authUsers.name,
      authorImage: authUsers.image,
      createdAt: scorecards.createdAt,
    })
    .from(scorecards)
    .leftJoin(authUsers, eq(authUsers.id, scorecards.authorId))
    .where(
      and(
        eq(scorecards.workspaceId, workspace.id),
        eq(scorecards.candidateId, candidate.id),
      ),
    )
    .orderBy(desc(scorecards.createdAt));

  // Blind feedback: others' scorecards stay hidden until the viewer has
  // submitted their own for the application (see scorecards/visibility.ts).
  const blindMode = await getBlindFeedbackMode(workspace.id);
  const { visible: visibleScorecardRows, hidden: hiddenScorecardCount } =
    splitVisibleScorecards(
      scorecardRows.filter((row) => inProfileScope(row.applicationId)),
      {
        userId: actor.userId,
        permissions: actor.permissions,
        blindEnabled: blindMode !== "off",
        strict: blindMode === "strict",
        owed: blindMode === "strict" ? await owedFeedbackApplicationIds(actor) : undefined,
      },
    );
  const [scorecardEdits, scorecardVersions] = await Promise.all([
    loadScorecardEdits(workspace.id, visibleScorecardRows.map((row) => row.id)),
    loadRubricVersions(workspace.id, visibleScorecardRows.map((row) => row.rubricId)),
  ]);
  const seesPrivate = seesPrivateCriteria(actor.permissions);

  const aiEvaluationRows = await db
    .select({
      id: aiEvaluations.id,
      applicationId: aiEvaluations.applicationId,
      rubricId: aiEvaluations.rubricId,
      source: aiEvaluations.source,
      engineVersion: aiEvaluations.engineVersion,
      rubricVersion: aiEvaluations.rubricVersion,
      evidenceCoverage: aiEvaluations.evidenceCoverage,
      confidence: aiEvaluations.confidence,
      requiresHumanReview: aiEvaluations.requiresHumanReview,
      evaluationStatus: aiEvaluations.evaluationStatus,
      provider: aiEvaluations.provider,
      modelId: aiEvaluations.modelId,
      score: aiEvaluations.score,
      recommendation: aiEvaluations.recommendation,
      summary: aiEvaluations.summary,
      strengths: aiEvaluations.strengths,
      gaps: aiEvaluations.gaps,
      criteria: aiEvaluations.criteria,
      usedResume: aiEvaluations.usedResume,
      updatedAt: aiEvaluations.updatedAt,
      impactHighlightsSnapshot: aiEvaluations.impactHighlightsSnapshot,
      criterionDetailsSnapshot: aiEvaluations.criterionDetailsSnapshot,
      evaluationMetadataSnapshot: aiEvaluations.evaluationMetadataSnapshot,
    })
    .from(aiEvaluations)
    .where(
      and(
        eq(aiEvaluations.workspaceId, workspace.id),
        eq(aiEvaluations.candidateId, candidate.id),
      ),
    )
    .orderBy(desc(aiEvaluations.updatedAt));

  // A panelist who has not submitted sees neither scores nor verdicts.
  const hiddenEvaluations = await hiddenScoreApplicationIds(
    actor,
    aiEvaluationRows.map((row) => row.applicationId),
  );
  const limitedByAiLimit = new Set(
    aiEvaluationRows.filter((row) => (row.evaluationMetadataSnapshot as { aiLimitReached?: boolean } | null)?.aiLimitReached).map((row) => row.id),
  );
  const shownEvaluationIds = aiEvaluationRows
    .map((row) => row.applicationId)
    .filter((id) => inProfileScope(id) && !hiddenEvaluations.has(id));
  const [scoreFacts, evaluationDetails, newerResume] = await Promise.all([
    loadScoreFacts(workspace.id, shownEvaluationIds),
    loadEvaluationDetails(workspace.id, shownEvaluationIds, actor),
    resumeChangedSince(workspace.id, shownEvaluationIds),
  ]);

  const tagRows = await db
    .select({ id: candidateTags.id, label: candidateTags.label })
    .from(candidateTags)
    .where(
      and(
        eq(candidateTags.workspaceId, workspace.id),
        eq(candidateTags.candidateId, candidate.id),
      ),
    )
    .orderBy(candidateTags.label);

  const canonicalMessageRows = await db
    .select({
      id: mailMessages.id,
      direction: mailMessages.direction,
      subject: mailMessages.subject,
      body: mailMessages.textBody,
      toEmails: mailMessages.toEmails,
      fromEmail: mailMessages.fromEmail,
      source: mailThreads.source,
      createdAt: mailMessages.receivedAt,
      threadId: mailMessages.threadId,
      applicationId: mailMessages.applicationId,
      readAt: mailMessages.readAt,
      deliveryStatus: mailMessages.deliveryStatus,
      portalAt: mailThreads.portalAt,
    })
    .from(mailMessages)
    .innerJoin(
      mailThreads,
      and(
        eq(mailThreads.id, mailMessages.threadId),
        eq(mailThreads.workspaceId, workspace.id),
      ),
    )
    .where(
      and(
        eq(mailMessages.workspaceId, workspace.id),
        eq(mailMessages.candidateId, candidate.id),
      ),
    )
    .orderBy(desc(mailMessages.receivedAt));

  const messageAttachments = canonicalMessageRows.length
    ? await db
        .select({
          id: mailAttachments.id,
          messageId: mailAttachments.messageId,
          filename: mailAttachments.filename,
          contentType: mailAttachments.contentType,
          size: mailAttachments.size,
          storageKey: mailAttachments.storageKey,
        })
        .from(mailAttachments)
        .where(
          and(
            eq(mailAttachments.workspaceId, workspace.id),
            inArray(
              mailAttachments.messageId,
              canonicalMessageRows.map((message) => message.id),
            ),
          ),
        )
        // Unordered rows made any position-based reference unstable.
        .orderBy(asc(mailAttachments.createdAt), asc(mailAttachments.id))
    : [];
  const attachmentsByMessage = new Map<string, typeof messageAttachments>();
  for (const attachment of messageAttachments) {
    const list = attachmentsByMessage.get(attachment.messageId) ?? [];
    list.push(attachment);
    attachmentsByMessage.set(attachment.messageId, list);
  }
  // Messages kept before the unified model existed. Those already copied into
  // `mail_messages` are in `canonicalMessageRows`; showing them again would
  // duplicate them, so only the ones never migrated are added.
  const legacyMessageRows = await db
    .select()
    .from(candidateMessages)
    .where(
      and(
        eq(candidateMessages.workspaceId, workspace.id),
        eq(candidateMessages.candidateId, candidate.id),
        notExists(
          db
            .select({ id: mailUnificationMigrations.id })
            .from(mailUnificationMigrations)
            .where(
              and(
                eq(mailUnificationMigrations.workspaceId, workspace.id),
                eq(
                  mailUnificationMigrations.candidateMessageId,
                  candidateMessages.id,
                ),
              ),
            ),
        ),
      ),
    );
  const portalMessages = await portalMessagesEnabled(workspace.id);
  const messageRows = [
    ...canonicalMessageRows,
    ...legacyMessageRows.map((message) => ({
      id: message.id,
      direction: message.direction,
      subject: message.subject,
      body: message.body,
      toEmails: [message.toEmail],
      fromEmail: message.fromEmail,
      source: "provider" as const,
      createdAt: message.createdAt,
      threadId: null,
      applicationId: message.applicationId,
      readAt: message.readAt,
      deliveryStatus: null,
      legacyAttachments: Array.isArray(message.attachments)
        ? message.attachments
        : [],
    })),
  ].sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime());

  const applicationIds = candidateApplications.map(
    (application) => application.id,
  );

  const events =
    applicationIds.length > 0
      ? await db
          .select({
            id: activityEvents.id,
            entityType: activityEvents.entityType,
            entityId: activityEvents.entityId,
            type: activityEvents.type,
            metadata: activityEvents.metadata,
            actorName: authUsers.name,
            actorImage: authUsers.image,
            createdAt: activityEvents.createdAt,
          })
          .from(activityEvents)
          .leftJoin(authUsers, eq(authUsers.id, activityEvents.actorId))
          .where(
            and(
              eq(activityEvents.workspaceId, workspace.id),
              or(
                and(
                  eq(activityEvents.entityType, "candidate"),
                  eq(activityEvents.entityId, candidate.id),
                ),
                and(
                  eq(activityEvents.entityType, "application"),
                  inArray(activityEvents.entityId, applicationIds),
                ),
              ),
            ),
          )
          .orderBy(desc(activityEvents.createdAt), desc(activityEvents.id))
          .limit(500)
      : await db
          .select({
            id: activityEvents.id,
            entityType: activityEvents.entityType,
            entityId: activityEvents.entityId,
            type: activityEvents.type,
            metadata: activityEvents.metadata,
            actorName: authUsers.name,
            actorImage: authUsers.image,
            createdAt: activityEvents.createdAt,
          })
          .from(activityEvents)
          .leftJoin(authUsers, eq(authUsers.id, activityEvents.actorId))
          .where(
            and(
              eq(activityEvents.workspaceId, workspace.id),
              eq(activityEvents.entityType, "candidate"),
              eq(activityEvents.entityId, candidate.id),
            ),
          )
          .orderBy(desc(activityEvents.createdAt), desc(activityEvents.id))
          .limit(500);

  const applicationJobTitles = new Map(
    candidateApplications.map((application) => [
      application.id,
      application.jobTitle,
    ]),
  );
  // Candidate-level activity can name an application or a job in its metadata
  // (a document request, a referral). A restricted actor keeps such an event
  // only when every link it carries is inside the actor's scope; an event with
  // no link is candidate-level and stays.
  const eventJobsInScope = restricted
    ? await jobIdsInScope(
        actor,
        events.flatMap((event) => {
          const jobId = textFromMetadata(event.metadata, "jobId");
          return jobId ? [jobId] : [];
        }),
      )
    : null;
  const visibleEvents = restricted
    ? events.filter((event) => {
        const applicationId = textFromMetadata(event.metadata, "applicationId");
        if (applicationId && !scopedApplicationIds.has(applicationId)) return false;
        const jobId = textFromMetadata(event.metadata, "jobId");
        return !jobId || eventJobsInScope!.has(jobId);
      })
    : events;

  const stageIds = events
    .map((event) => textFromMetadata(event.metadata, "toStageId"))
    .filter((stageId): stageId is string => Boolean(stageId));
  const stageRows =
    stageIds.length > 0
      ? await db
          .select({ id: jobStages.id, name: jobStages.name })
          .from(jobStages)
          .where(
            and(
              eq(jobStages.workspaceId, workspace.id),
              inArray(jobStages.id, stageIds),
            ),
          )
      : [];
  const stageNames = new Map(stageRows.map((stage) => [stage.id, stage.name]));

  const tl = await getTranslations("labels.candidates.activity");
  const ilt = await getTranslations("labels.interviews");
  const tv = await getTranslations("features.evaluationView");
  // When an interview the candidate moved was and is, on the workspace's clock.
  const interviewClock = visibleEvents.some((event) => event.type.startsWith("interview."))
    ? new Intl.DateTimeFormat(await getLocale(), {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        // Named, so nobody reads the workspace's clock as their own.
        timeZoneName: "short",
        timeZone: normalizeTimeZone(
          (
            await db
              .select({ timeZone: workspaceSettings.timezone })
              .from(workspaceSettings)
              .where(eq(workspaceSettings.organizationId, workspace.id))
          )[0]?.timeZone,
        ),
      })
    : null;
  // `application.imported` is for the record; the application's own entry in
  // the timeline already says which system it came from.
  const activity: CandidateActivityItem[] = visibleEvents.filter((event) => event.type !== "application.imported").map((event) => {
    const mapped = (() => {
    if (event.type === "application.created") {
      const jobTitle = applicationJobTitles.get(event.entityId) ?? tl("aJob");
      const source = textFromMetadata(event.metadata, "source");
      const system = importSystemName(
        candidateApplications.find((application) => application.id === event.entityId)?.source,
      );
      return {
        id: event.id,
        type: event.type,
        label:
          system
            ? tl("importedFrom", { system, job: jobTitle })
            : source === "csv_import"
            ? tl("addedViaCsvImport", { job: jobTitle })
            : tl("appliedToJob", { job: jobTitle }),
        actorName: event.actorName,
        createdAt: event.createdAt,
      };
    }

    if (event.type === "stage.changed") {
      const toStageId = textFromMetadata(event.metadata, "toStageId");
      return {
        id: event.id,
        type: event.type,
        label: tl("movedToStage", {
          stage: toStageId ? (stageNames.get(toStageId) ?? tl("anotherStage")) : tl("anotherStage"),
        }),
        actorName: event.actorName,
        createdAt: event.createdAt,
      };
    }

    if (event.type === "note.added") {
      return {
        id: event.id,
        type: event.type,
        label: tl("noteAdded"),
        actorName: event.actorName,
        createdAt: event.createdAt,
      };
    }

    if (event.type === "referral.added") {
      return {
        id: event.id,
        type: event.type,
        label: tl("referred"),
        actorName: event.actorName,
        createdAt: event.createdAt,
      };
    }

    if (event.type === "referral.removed") {
      return {
        id: event.id,
        type: event.type,
        label: tl("referralRemoved"),
        actorName: event.actorName,
        createdAt: event.createdAt,
      };
    }

    if (event.type === "note.mentioned") {
      const who = textFromMetadata(event.metadata, "mentionedName");
      return {
        id: event.id,
        type: event.type,
        label: who ? tl("mentionedPerson", { name: who }) : tl("mentionedTeammate"),
        actorName: event.actorName,
        createdAt: event.createdAt,
      };
    }

    if (event.type === "candidate.updated") {
      return {
        id: event.id,
        type: event.type,
        label: tl("profileUpdated"),
        actorName: event.actorName,
        createdAt: event.createdAt,
      };
    }

    if (event.type === "candidate.email_changed") {
      return {
        id: event.id,
        type: event.type,
        label: tl("emailChanged"),
        actorName: event.actorName,
        createdAt: event.createdAt,
      };
    }

    if (event.type === "application.human_review_requested") {
      return {
        id: event.id,
        type: event.type,
        label: tl("humanReviewRequested"),
        actorName: event.actorName,
        createdAt: event.createdAt,
      };
    }

    if (event.type === "file.uploaded") {
      return {
        id: event.id,
        type: event.type,
        label: textFromMetadata(event.metadata, "fileName")
          ? tl("fileUploadedNamed", { name: textFromMetadata(event.metadata, "fileName") ?? "" })
          : tl("fileUploaded"),
        actorName: event.actorName,
        createdAt: event.createdAt,
      };
    }

    if (event.type === "application.hired") {
      return {
        id: event.id,
        type: event.type,
        label: tl("markedAsHired"),
        actorName: event.actorName,
        createdAt: event.createdAt,
      };
    }

    if (event.type === "application.withdrawn") {
      return {
        id: event.id,
        type: event.type,
        label:
          textFromMetadata(event.metadata, "reason") === "hired_for_another_role"
            ? tl("withdrawnHiredElsewhere")
            : textFromMetadata(event.metadata, "via") === "candidate"
              ? [candidateWithdrawalLabel(event.metadata, tl), textFromMetadata(event.metadata, "note")]
                  .filter(Boolean)
                  .join(": ")
              : tl("markedAsWithdrawn"),
        actorName: event.actorName,
        createdAt: event.createdAt,
      };
    }

    if (event.type === "application.reactivated") {
      return {
        id: event.id,
        type: event.type,
        label: tl("reopened"),
        actorName: event.actorName,
        createdAt: event.createdAt,
      };
    }

    if (
      event.type === "evaluation.ai_generated" ||
      event.type === "evaluation.rules_generated"
    ) {
      // Coverage travels with the score; entries written before it did show neither.
      const metadata = (event.metadata ?? {}) as Record<string, unknown>;
      const { score, source, evidenceCoverage, evidenceCoverageBasis } = metadata;
      const hidden = event.entityType === "application" && hiddenEvaluations.has(event.entityId);
      const suffix =
        !hidden && typeof score === "number" && typeof evidenceCoverage === "number"
          ? ` · ${tv("score", { score })} · ${tv(coverageMessageKey(evidenceCoverageBasis), { percent: evidenceCoverage })}`
          : "";
      return {
        id: event.id,
        type: event.type,
        label: tl(source === "rules" || event.type === "evaluation.rules_generated" ? "automaticEvaluation" : "aiEvaluation", {
          suffix,
        }),
        actorName: event.actorName,
        createdAt: event.createdAt,
      };
    }

    if (event.type === "application.rejected") {
      const reasonLabel = textFromMetadata(event.metadata, "reasonLabel");
      const note = textFromMetadata(event.metadata, "note");
      const emailSent = isRecord(event.metadata) ? event.metadata.emailSent : undefined;
      return {
        id: event.id,
        type: event.type,
        label: reasonLabel ? tl("rejectedWithReason", { reason: reasonLabel }) : tl("markedAsRejected"),
        detail:
          [note, emailSent === false ? tl("noEmailSent") : null]
            .filter(Boolean)
            .join(" · ") || null,
        actorName: event.actorName,
        createdAt: event.createdAt,
      };
    }

    if (event.type.startsWith("interview.")) {
      const interviewLabels: Record<string, string> = {
        "interview.scheduled": tl("interviewScheduled"),
        "interview.canceled": tl("interviewCanceled"),
        "interview.completed": tl("interviewCompleted"),
        "interview.rescheduled": tl("interviewRescheduled"),
        "interview.updated": tl("interviewUpdated"),
        "interview.no_show": tl("interviewNoShow"),
        "interview.confirmed": tl("interviewConfirmed"),
        "interview.reschedule_requested": tl("interviewRescheduleRequested"),
        "interview.effects_failed": tl("interviewEffectsFailed"),
      };
      const meta = isRecord(event.metadata) ? event.metadata : null;
      const interviewType =
        meta && typeof meta.type === "string"
          ? (meta.type as InterviewType)
          : null;
      const interviewMode =
        meta && typeof meta.mode === "string"
          ? (meta.mode as InterviewMode)
          : null;
      const typeLabel = interviewType
        ? interviewTypeLabel(interviewType, ilt)
        : null;
      const modeLabel = interviewMode
        ? interviewModeLabel(interviewMode, ilt)
        : null;
      const suffix = [typeLabel, modeLabel].filter(Boolean).join(" · ");
      const byCandidate = meta?.via === "candidate";
      if (byCandidate && event.type === "interview.rescheduled") {
        interviewLabels["interview.rescheduled"] = tl("interviewMovedByCandidate");
      }
      if (byCandidate && event.type === "interview.canceled") {
        interviewLabels["interview.canceled"] = tl("interviewCanceledByCandidate");
      }
      const at = (value: unknown) =>
        typeof value === "string" && interviewClock ? interviewClock.format(new Date(value)) : null;
      const from = at(meta?.from);
      const to = at(meta?.to);
      const history = [
        from && to ? tl("interviewMovedFromTo", { from, to }) : from,
        textFromMetadata(event.metadata, "candidateReason"),
      ].filter(Boolean);
      return {
        id: event.id,
        type: event.type,
        label: suffix
          ? tl("labelWithDetail", { label: interviewLabels[event.type] ?? event.type, detail: suffix })
          : (interviewLabels[event.type] ?? event.type),
        detail: history.join(" · ") || null,
        actorName: event.actorName,
        createdAt: event.createdAt,
      };
    }

    if (event.type.startsWith("offer.")) {
      const offerLabels: Record<string, string> = {
        "offer.created": tl("offerDrafted"),
        "offer.sent": tl("offerSent"),
        "offer.accepted": tl("offerAccepted"),
        "offer.declined": tl("offerDeclined"),
        "offer.withdrawn": tl("offerWithdrawn"),
        "offer.expired": tl("offerExpired"),
        "offer.deadline_extended": tl("offerDeadlineExtended"),
        "offer.request_created": tl("offerRequestCreated"),
        "offer.request_answered": tl("offerRequestAnswered"),
        "offer.approval_requested": tl("offerApprovalRequested"),
        "offer.approval_approved": tl("offerApprovalApproved"),
        "offer.approval_rejected": tl("offerApprovalRejected"),
        "offer.approval_cancelled": tl("offerApprovalCancelled"),
      };
      const title = textFromMetadata(event.metadata, "title");
      return {
        id: event.id,
        type: event.type,
        label: title
          ? tl("labelWithDetail", { label: offerLabels[event.type] ?? event.type, detail: title })
          : (offerLabels[event.type] ?? event.type),
        actorName: event.actorName,
        createdAt: event.createdAt,
      };
    }

    if (event.type.startsWith("document.")) {
      const documentLabels: Record<string, string> = {
        "document.requested": tl("documentsRequested"),
        "document.submitted": tl("documentSubmitted"),
        "document.uploaded": tl("documentAdded"),
        "document.signature_sent": tl("sentForSignature"),
        "document.signature_changed": tl("signatureStatusChanged"),
        "document.signature_voided": tl("signatureRequestVoided"),
        "document.expired": tl("documentExpired"),
      };
      const title = textFromMetadata(event.metadata, "title");
      return {
        id: event.id,
        type: event.type,
        label: title
          ? tl("labelWithDetail", { label: documentLabels[event.type] ?? tl("documentActivity"), detail: title })
          : (documentLabels[event.type] ?? tl("documentActivity")),
        actorName: event.actorName,
        createdAt: event.createdAt,
      };
    }

    if (event.type === "application.owner_changed") {
      const ownerName = textFromMetadata(event.metadata, "toOwnerName");
      return {
        id: event.id,
        type: event.type,
        label: ownerName ? tl("ownerChanged", { name: ownerName }) : tl("ownerCleared"),
        actorName: event.actorName,
        createdAt: event.createdAt,
      };
    }

    if (event.type === "feedback.requested") {
      const names = isRecord(event.metadata) && Array.isArray(event.metadata.reviewerNames)
        ? event.metadata.reviewerNames.filter((name): name is string => typeof name === "string" && name.length > 0)
        : [];
      return {
        id: event.id,
        type: event.type,
        label: names.length > 0 ? tl("feedbackRequestedFrom", { names: names.join(", ") }) : tl("feedbackRequested"),
        actorName: event.actorName,
        createdAt: event.createdAt,
      };
    }

    if (event.type === "candidate.merged") {
      const name = textFromMetadata(event.metadata, "mergedCandidateName");
      return {
        id: event.id,
        type: event.type,
        label: name ? tl("mergedDuplicate", { name }) : tl("mergedDuplicateUnnamed"),
        actorName: event.actorName,
        createdAt: event.createdAt,
      };
    }

    if (event.type === "candidate.anonymized") {
      return {
        id: event.id,
        type: event.type,
        label: tl("anonymized"),
        actorName: event.actorName,
        createdAt: event.createdAt,
      };
    }

    return {
      id: event.id,
      type: event.type,
      label: event.type,
      actorName: event.actorName,
      createdAt: event.createdAt,
    };
    })();
    return {
      ...mapped,
      actorImage: event.actorImage,
      applicationId: event.entityType === "application" ? event.entityId : null,
    };
  });

  // Check if candidate is in the pool
  const [poolEntry] = await db
    .select({ id: poolEntries.id })
    .from(poolEntries)
    .where(
      and(
        eq(poolEntries.workspaceId, workspace.id),
        eq(poolEntries.candidateId, candidate.id),
        isNull(poolEntries.removedAt),
      ),
    )
    .limit(1);

  const inPool = !!poolEntry;

  const referredByUsers = alias(authUsers, "referred_by_users");
  const createdByUsers = alias(authUsers, "created_by_users");
  const referralRows = await db
    .select({
      id: candidateReferrals.id,
      note: candidateReferrals.note,
      featured: candidateReferrals.featured,
      createdAt: candidateReferrals.createdAt,
      jobId: candidateReferrals.jobId,
      jobTitle: jobs.title,
      referredById: candidateReferrals.referredById,
      referredByName: referredByUsers.name,
      createdById: candidateReferrals.createdById,
      createdByName: createdByUsers.name,
    })
    .from(candidateReferrals)
    .leftJoin(jobs, eq(jobs.id, candidateReferrals.jobId))
    .innerJoin(referredByUsers, eq(referredByUsers.id, candidateReferrals.referredById))
    .innerJoin(createdByUsers, eq(createdByUsers.id, candidateReferrals.createdById))
    .where(
      and(
        eq(candidateReferrals.workspaceId, workspace.id),
        eq(candidateReferrals.candidateId, candidate.id),
      ),
    )
    .orderBy(desc(candidateReferrals.featured), desc(candidateReferrals.createdAt));

  // A referral to a job outside the actor's scope names that job, so it is
  // hidden from a restricted actor. A referral with no job is candidate-level.
  const referralJobsInScope = restricted
    ? await jobIdsInScope(
        actor,
        referralRows.flatMap((row) => (row.jobId ? [row.jobId] : [])),
      )
    : null;
  const referrals = referralRows
    .filter((row) => !restricted || !row.jobId || referralJobsInScope!.has(row.jobId))
    .map((row) => ({
    id: row.id,
    note: row.note,
    featured: row.featured,
    createdAt: row.createdAt.toISOString(),
    jobId: row.jobId,
    jobTitle: row.jobTitle,
    referredById: row.referredById,
    referredByName: row.referredByName,
    createdById: row.createdById,
    createdByName: row.createdByName,
  }));

  const privacyRequests = await db
    .select({
      id: dsarRequests.id,
      type: dsarRequests.type,
      status: dsarRequests.status,
      requestedBy: dsarRequests.requestedBy,
      processedBy: dsarRequests.processedBy,
      notes: dsarRequests.notes,
      blockedReason: dsarRequests.blockedReason,
      blockedAt: dsarRequests.blockedAt,
      reviewDueAt: dsarRequests.reviewDueAt,
      createdAt: dsarRequests.createdAt,
      completedAt: dsarRequests.completedAt,
    })
    .from(dsarRequests)
    .where(
      and(
        eq(dsarRequests.workspaceId, workspace.id),
        eq(dsarRequests.candidateId, candidate.id),
      ),
    )
    .orderBy(desc(dsarRequests.createdAt));

  return {
    workspaceId: workspace.id,
    candidate: {
      ...candidate,
      location: candidate.address ?? candidate.location,
      educationEntries,
      experienceEntries,
    },
    inPool,
    referrals,
    applications: candidateApplications.map(
      ({
        rejectionReasonCode,
        rejectionNote,
        rejectedAt,
        storedStageKind,
        jobDeletedAt,
        ...application
      }) => ({
        ...application,
        /** The job is in the trash: its applications are not offered for decisions. */
        jobTrashed: jobDeletedAt !== null,
        /** What the current stage means; decisions follow it, never the name. */
        currentStageKind: application.currentStageName
          ? effectiveStageKind({ kind: storedStageKind, name: application.currentStageName })
          : null,
        rejection:
          application.status === "rejected"
            ? {
                reasonLabel: rejectionReasonLabel(rejectionReasonCode, reasonLabels),
                note: rejectionNote,
                rejectedAt: rejectedAt?.toISOString() ?? null,
              }
            : null,
        answers: answersByApplication.get(application.id) ?? [],
      }),
    ),
    notes: notes.map((note) => ({
      id: note.id,
      body: note.body,
      createdAt: note.createdAt.toISOString(),
      updatedAt: note.updatedAt.toISOString(),
      authorId: note.authorId,
      authorName: note.authorName,
      authorEmail: note.authorEmail,
      authorImage: note.authorImage,
      mentions: Array.isArray(note.mentions)
        ? (note.mentions as NoteMention[])
        : [],
    })),
    files,
    activity,
    scorecards: visibleScorecardRows.map((row) => ({
      id: row.id,
      applicationId: row.applicationId,
      rating: row.rating,
      comment: row.comment,
      stageName: row.stageName,
      interviewId: row.interviewId,
      criteria: structuredEntries(row.criteria, seesPrivate),
      criteriaVersion: row.rubricId ? (scorecardVersions.get(row.rubricId) ?? null) : null,
      editedAt: scorecardEdits.get(row.id)?.toISOString() ?? null,
      isMine: row.authorId === actor.userId,
      authorName: row.authorName,
      authorImage: row.authorImage,
      createdAt: row.createdAt.toISOString(),
    })),
    hiddenScorecardCount,
    hiddenEvaluationApplicationIds: [...hiddenEvaluations].filter(inProfileScope),
    aiEvaluations: (await shareableEvaluationText(aiEvaluationRows, actor)).filter((row) => inProfileScope(row.applicationId) && !hiddenEvaluations.has(row.applicationId)).map((row) => {
      const details = criterionDetailsByLabel(row.criterionDetailsSnapshot);
      return {
      id: row.id,
      applicationId: row.applicationId,
      source: (row.source === "rules" ? "rules" : "ai") as "ai" | "rules",
      aiLimited: limitedByAiLimit.has(row.id),
      engineVersion: row.engineVersion,
      rubricVersion: row.rubricVersion,
      ...(scoreFacts.get(row.applicationId) ?? {
        ...UNREVIEWED,
        ...coverageOfCriteria(row.source, row.evidenceCoverage, row.criteria),
      }),
      detail: evaluationDetails.get(row.applicationId),
      confidence: row.confidence,
      requiresHumanReview: row.requiresHumanReview,
      materialChanged: row.evaluationStatus === MATERIAL_CHANGED,
      resumeChanged: newerResume.has(row.applicationId),
      provider: row.provider,
      modelId: row.modelId,
      score: row.score,
      recommendation: row.recommendation,
      summary: row.summary,
      strengths: Array.isArray(row.strengths)
        ? (row.strengths as string[])
        : [],
      gaps: Array.isArray(row.gaps) ? (row.gaps as string[]) : [],
      // Prefer full criterionAssessments (details) as canonical UI path — do not
      // truncate to the legacy 8-item criteria JSON when the snapshot is present.
      criteria: (() => {
        // The rules snapshot is the rules engine's own breakdown; an AI score
        // shows the AI's criteria (rows saved before this fix still carry a
        // rules snapshot next to an AI score, so gate on the source).
        const stored = Array.isArray(row.criteria) ? (row.criteria as AiEvaluationCriterion[]) : [];
        // Verdict rows of a published version are complete as stored.
        if (stored.some((criterion) => "key" in criterion)) return stored;
        if (row.source === "rules" && details.size > 0) {
          return [...details.values()].map((detail) => ({
            label: detail.label ?? "",
            score: detail.score ?? null,
            evidence: detail.evidence ?? null,
            status: detail.status,
            evidenceStrength: detail.evidenceStrength,
            lastEvidenceDate: detail.lastEvidenceDate,
            matchMethod: detail.matchMethod,
          }));
        }
        // Legacy adapter only: merge sparse status onto truncated criteria JSON.
        return stored.map((criterion) => {
          const detail = details.get(criterion.label);
          return detail ? { ...criterion, ...detail } : criterion;
        });
      })(),
      usedResume: row.usedResume,
      updatedAt: row.updatedAt.toISOString(),
      impactHighlights: toImpactHighlights(row.impactHighlightsSnapshot),
      };
    }),
    tags: tagRows,
    privacyRequests,
    messages: messageRows.filter((row) => inProfileScope(row.applicationId)).map((row) => ({
      id: row.id,
      threadId: row.threadId,
      applicationId: row.applicationId,
      direction: row.direction,
      transport: row.source,
      portal: portalMessages && "portalAt" in row && row.portalAt !== null,
      subject: row.subject,
      body: row.body,
      toEmail: Array.isArray(row.toEmails) ? String(row.toEmails[0] ?? "") : "",
      fromEmail: row.fromEmail,
      status:
        row.deliveryStatus === "bounced"
          ? ("bounced" as const)
          : row.deliveryStatus === "complained"
            ? ("complained" as const)
            : ("sent" as const),
      read: row.readAt !== null,
      authorName: null,
      attachments: ("legacyAttachments" in row
        ? row.legacyAttachments
        : (attachmentsByMessage.get(row.id) ?? [])) as Array<{
        id?: string;
        filename: string;
        contentType: string;
        size: number;
        storageKey: string;
      }>,
      createdAt: row.createdAt.toISOString(),
    })),
  };
}

export type TrashedCandidateItem = {
  id: string;
  fullName: string;
  email: string;
  githubUrl: string | null;
  deletedAt: Date;
  /** A permanent deletion that was tried and has not finished; only for who may delete. */
  deletion: (UnfinishedDeletion & { remaining: ExternalItem[] }) | null;
};

/**
 * Candidates moved to the trash (soft-deleted), most recently deleted first. A
 * role limited to some jobs gets only the deletions of its own people that
 * could not finish, and only when it may delete; the rest of the trash is for
 * unrestricted roles.
 */
export async function listTrashedCandidates(): Promise<TrashedCandidateItem[]> {
  const { organization: workspace } = await getWorkspaceContext();
  const actor = await resolveSearchActor();

  const rows = await db
    .select({
      id: candidates.id,
      firstName: candidates.firstName,
      lastName: candidates.lastName,
      email: candidates.email,
      githubUrl: candidates.githubUrl,
      deletedAt: candidates.deletedAt,
    })
    .from(candidates)
    .where(
      and(
        eq(candidates.workspaceId, workspace.id),
        isNotNull(candidates.deletedAt),
        // A merged duplicate is a redirect stub, not something to restore.
        isNull(candidates.mergedIntoId),
        candidateScopeSql(actor, candidates.id),
      ),
    )
    .orderBy(desc(candidates.deletedAt));

  const mayDelete = (await getMemberPermissions(workspace.id, actor.userId)).includes("candidates:delete");
  const unfinished = await unfinishedDeletions(workspace.id, mayDelete ? rows.map((row) => row.id) : []);
  const listed = isUnrestrictedScope(actor.scope) ? rows : rows.filter((row) => unfinished.has(row.id));
  return Promise.all(
    listed.map(async (row) => {
      const state = unfinished.get(row.id);
      return {
        id: row.id,
        fullName: `${row.firstName} ${row.lastName}`,
        email: row.email,
        githubUrl: row.githubUrl,
        deletedAt: row.deletedAt as Date,
        deletion: state
          ? { ...state, remaining: await remainingExternalItems(workspace.id, row.id) }
          : null,
      };
    }),
  );
}

/**
 * Options for the single-candidate lifecycle functions. By default the signed-in
 * caller's role scope applies, like every other candidate read and write.
 * `bypassRoleScope` is for system flows that act on a request rather than on a
 * person's scope (DSAR erasure, the deletion worker).
 */
export type CandidateLifecycleOptions = {
  bypassRoleScope?: boolean;
  /**
   * Trashing refuses a candidate who has a hired application: a hire is part of
   * the company's record. Only a legal erasure (DSAR) may override that.
   */
  allowHired?: boolean;
};

async function lifecycleScopeSql(
  options: CandidateLifecycleOptions | undefined,
) {
  if (options?.bypassRoleScope) return undefined;
  return candidateScopeSql(await resolveSearchActor(), candidates.id);
}

/** Move a candidate to the trash (soft delete) , reversible. */
export async function trashCandidate(
  candidateId: string,
  options?: CandidateLifecycleOptions,
) {
  const t = await getTranslations("server.candidates.data");
  const { organization: workspace } = await getWorkspaceContext();
  const scope = await lifecycleScopeSql(options);

  const [candidate] = await db
    .update(candidates)
    .set({ deletedAt: new Date() })
    .where(
      and(
        eq(candidates.id, candidateId),
        eq(candidates.workspaceId, workspace.id),
        isNull(candidates.deletedAt),
        scope,
        options?.allowHired ? undefined : hasNoHiredApplication(workspace.id),
      ),
    )
    .returning({ id: candidates.id });
  if (candidate) return { ok: true } as const;

  // Nothing changed: say why when it was the hire that blocked it.
  const [hired] = await db
    .select({ id: applications.id })
    .from(applications)
    .innerJoin(candidates, eq(candidates.id, applications.candidateId))
    .where(
      and(
        eq(applications.workspaceId, workspace.id),
        eq(applications.candidateId, candidateId),
        eq(applications.status, "hired"),
        isNull(candidates.deletedAt),
        scope,
      ),
    )
    .limit(1);
  return {
    ok: false,
    error: hired && !options?.allowHired ? t("candidateHired") : t("candidateNotFound"),
  } as const;
}

/** Move multiple candidates to the trash (soft delete) , reversible. */
export async function trashCandidates(candidateIds: string[]) {
  const { organization: workspace } = await getWorkspaceContext();
  // Ids come from the client: a role limited to assigned jobs/departments may
  // only trash candidates inside its scope, like every single-candidate path.
  const actor = await resolveSearchActor();

  const rows = await db
    .update(candidates)
    .set({ deletedAt: new Date() })
    .where(
      and(
        inArray(candidates.id, candidateIds),
        eq(candidates.workspaceId, workspace.id),
        isNull(candidates.deletedAt),
        candidateScopeSql(actor, candidates.id),
        hasNoHiredApplication(workspace.id),
      ),
    )
    .returning({ id: candidates.id });

  return { ok: true, count: rows.length, ids: rows.map((row) => row.id) } as const;
}

/** Restore a candidate out of the trash. A merged duplicate cannot be restored: its data moved to the survivor. */
export async function restoreCandidate(
  candidateId: string,
  options?: CandidateLifecycleOptions,
) {
  const t = await getTranslations("server.candidates.data");
  const { organization: workspace } = await getWorkspaceContext();
  const scope = await lifecycleScopeSql(options);

  const [candidate] = await db
    .update(candidates)
    .set({ deletedAt: null })
    .where(
      and(
        eq(candidates.id, candidateId),
        eq(candidates.workspaceId, workspace.id),
        isNull(candidates.mergedIntoId),
        scope,
      ),
    )
    .returning({ id: candidates.id });

  if (!candidate) return { ok: false, error: t("candidateNotFound") } as const;
  await releaseHoldsOfRestored(workspace.id, candidateId);
  await forgetCandidateDeletion(workspace.id, candidateId);
  return { ok: true } as const;
}

/** Whether a legal hold still protects any of these documents. */
async function blockedByHold(
  executor: Pick<typeof db, "select">,
  workspaceId: string,
  documentIds: string[],
): Promise<boolean> {
  if (documentIds.length === 0) return false;
  const [held] = await executor
    .select({ id: documentLegalHolds.id })
    .from(documentLegalHolds)
    .where(
      and(
        eq(documentLegalHolds.workspaceId, workspaceId),
        inArray(documentLegalHolds.documentId, documentIds),
        holdBlocks('"document_legal_holds"'),
      ),
    )
    .limit(1);
  return Boolean(held);
}

/** Permanently delete a trashed candidate and all related records (cascade). */
export async function permanentlyDeleteCandidate(
  candidateId: string,
  processedBy: string,
  workspaceId?: string,
  options?: CandidateLifecycleOptions,
) {
  const t = await getTranslations("server.candidates.data");
  const workspace = workspaceId
    ? { id: workspaceId }
    : (await getWorkspaceContext()).organization;
  // An explicit workspace id means a system caller (the deletion worker) with no
  // signed-in person, so there is no role scope to apply.
  const scope = await lifecycleScopeSql(
    workspaceId ? { bypassRoleScope: true } : options,
  );

  const [candidate] = await db
    .select({ avatarUrl: candidates.avatarUrl, email: candidates.email })
    .from(candidates)
    .where(
      and(
        eq(candidates.id, candidateId),
        eq(candidates.workspaceId, workspace.id),
        isNotNull(candidates.deletedAt),
        scope,
      ),
    )
    .limit(1);
  if (!candidate)
    return { ok: false, error: t("candidateNotFoundInTrash") } as const;
  const purgeStartedAt = Date.now();

  const applicationRows = await db
    .select({ id: applications.id })
    .from(applications)
    .where(
      and(
        eq(applications.workspaceId, workspace.id),
        eq(applications.candidateId, candidateId),
      ),
    );
  const applicationIds = applicationRows.map((row) => row.id);

  const ref = { workspaceId: workspace.id, candidateId };
  // Candidate rows cascade-delete most ATS data, but several historical and
  // hub tables intentionally use SET NULL or have polymorphic links. Each
  // domain of `lifecycle/` erases its own.
  const uniqueDocumentIds = await candidateDocumentIds(db, ref, applicationIds);
  const documentRows =
    uniqueDocumentIds.length > 0
      ? await db
          .select({ signatureEnvelopeRefId: documents.signatureEnvelopeRefId })
          .from(documents)
          .where(
            and(
              eq(documents.workspaceId, workspace.id),
              inArray(documents.id, uniqueDocumentIds),
            ),
          )
      : [];

  const candidateOfferRows = await db
    .select({ signatureEnvelopeRefId: offers.signatureEnvelopeRefId })
    .from(offers)
    .where(
      and(
        eq(offers.workspaceId, workspace.id),
        or(
          eq(offers.candidateId, candidateId),
          applicationIds.length > 0
            ? inArray(offers.applicationId, applicationIds)
            : undefined,
        ),
      ),
    );
  const signatureEnvelopeIds = [
    ...new Set(
      [
        ...documentRows.map((row) => row.signatureEnvelopeRefId),
        ...candidateOfferRows.map((row) => row.signatureEnvelopeRefId),
      ].filter((id): id is string => Boolean(id)),
    ),
  ];
  const signatureEnvelopeRows =
    signatureEnvelopeIds.length > 0
      ? await db
          .select({
            id: signatureEnvelopes.id,
            provider: signatureEnvelopes.provider,
            providerEnvelopeId: signatureEnvelopes.providerEnvelopeId,
            status: signatureEnvelopes.status,
          })
          .from(signatureEnvelopes)
          .where(
            and(
              eq(signatureEnvelopes.workspaceId, workspace.id),
              inArray(signatureEnvelopes.id, signatureEnvelopeIds),
            ),
          )
      : [];

  if (await blockedByHold(db, workspace.id, uniqueDocumentIds)) {
    return {
      ok: false,
      error: t("legalHoldBlocksErase"),
      // Stable marker: callers must not match on the (translated) message.
      legalHold: true,
    } as const;
  }

  // Candidate rows cascade-delete, but object storage does not. Remove every
  // workspace-owned resume, hub document, mail attachment, and avatar before
  // the rows;
  // fail closed if any object cannot be erased so the request can be retried.
  const owned = await eraseStorageKeys({
    ...ref,
    executor: db,
    applicationIds,
    addresses: await addressesWithOwn(db, ref),
  });
  const storageKeys = new Set(
    owned.keys
      .filter((url): url is string => Boolean(url))
      .map((url) => workspaceStorageKeyFromUrl(workspace.id, url) ?? url)
      .filter(
        (key) =>
          key.startsWith(`workspaces/${workspace.id}/`) ||
          key.startsWith(`mailboxes/${workspace.id}/`),
      ),
  );
  // Only DocuSeal holds a request of its own; one signed in Harly goes with the rows.
  const activeExternalSignatures = signatureEnvelopeRows.filter(
    (row) =>
      row.provider.toLowerCase() === "docuseal" &&
      !["voided", "archived"].includes(row.status.toLowerCase()),
  );
  if (activeExternalSignatures.length > 0) {
    const esignConfig = await getWorkspaceEsignConfig(workspace.id);
    if (!esignConfig) {
      return {
        ok: false,
        error: t("signatureProviderUnreachable"),
      } as const;
    }
    const signatureResults = await Promise.all(
      activeExternalSignatures.map((row) =>
        archiveSubmissionIdempotent(esignConfig, row.providerEnvelopeId),
      ),
    );
    if (signatureResults.some((result) => !result)) {
      return {
        ok: false,
        error:
          t("cancelSignatureFailed"),
      } as const;
    }
  }

  // Cancel what this candidate's interviews have at the providers before the
  // cascade delete removes the rows (and we lose the ids).
  const linkedInterviews = await linkedInterviewsOf(workspace.id, candidateId);

  for (const iv of linkedInterviews) {
    const cancellations = [
      iv.gcalEventId
        ? cancelCalendarEvent({
            workspaceId: workspace.id,
            interviewId: iv.id,
            ref: { provider: "google_calendar", eventId: iv.gcalEventId },
          }).then((result) => result.ok)
        : Promise.resolve(true),
      iv.teamsMeetingId
        ? cancelInterviewTeamsMeeting({
            workspaceId: workspace.id,
            interviewId: iv.id,
            teamsMeetingId: iv.teamsMeetingId,
          })
        : Promise.resolve(true),
      iv.zoomMeetingId
        ? cancelInterviewZoomMeeting({
            workspaceId: workspace.id,
            interviewId: iv.id,
            zoomMeetingId: iv.zoomMeetingId,
          })
        : Promise.resolve(true),
      iv.jitsiRoom
        ? cancelInterviewJitsiMeeting({
            workspaceId: workspace.id,
            interviewId: iv.id,
          })
        : Promise.resolve(true),
      iv.calBookingUid
        ? getWorkspaceCalConfig(workspace.id).then((config) =>
            config ? cancelCalBooking(config, iv.calBookingUid!) : false,
          )
        : Promise.resolve(true),
      iv.outlookEventId || iv.outlookMayHold
        ? cancelCalendarEvent({
            workspaceId: workspace.id,
            interviewId: iv.id,
            ref: { provider: "outlook_calendar", eventId: iv.outlookEventId ?? "" },
          }).then((result) => result.ok)
        : Promise.resolve(true),
    ];
    const results = await Promise.all(cancellations);
    if (results.some((result) => !result)) {
      const [, , zoomCancelled] = results;
      return {
        ok: false,
        error: zoomCancelled ? t("cancelInterviewFailed") : t("cancelZoomFailed"),
      } as const;
    }
  }

  const payloads = (await findCandidatePayloads([ref])).get(candidateId)!;

  const now = new Date();
  let held = false;
  let storageFailed = false;
  const purge = db.transaction(async (tx) => {
    const trashed = and(
      eq(candidates.id, candidateId),
      eq(candidates.workspaceId, workspace.id),
      isNotNull(candidates.deletedAt),
    );
    // Restored or deleted since the checks above: leave everything as it is.
    const [locked] = await tx.select({ id: candidates.id }).from(candidates).where(trashed).for("update");
    if (!locked) return [];
    // Placing a hold takes the same lock, so one placed since the check above is seen here.
    const documentIds = await candidateDocumentIds(tx, ref, applicationIds);
    if (await blockedByHold(tx, workspace.id, documentIds)) {
      held = true;
      return [];
    }
    // The rows cascade with the candidate; what was recorded about reading them does not.
    await forgetReadings(
      await tx
        .select({ id: candidateFiles.id, contentHash: candidateFiles.contentHash })
        .from(candidateFiles)
        .where(and(eq(candidateFiles.workspaceId, workspace.id), eq(candidateFiles.candidateId, candidateId))),
      tx,
    );
    await redactHoldRecords(tx, workspace.id, documentIds, await personOf(tx, ref, [candidateId]));
    await detachLiftedHolds(tx, workspace.id, documentIds);
    await eraseDomains(tx, ref, payloads, { processedBy, now });
    const rows = await tx.delete(candidates).where(trashed).returning({ id: candidates.id });
    // Files last of what cannot be undone: everything that can still refuse the
    // deletion has been asked, so a refusal never leaves a person without them.
    if (!(await eraseStoredFiles([...storageKeys]))) {
      storageFailed = true;
      // Rolls the rows back, so the deletion can be retried.
      tx.rollback();
    }
    return rows;
  });
  const [deleted] = await purge.catch((error: unknown) => {
    if (error instanceof CandidateBusyError) return [null];
    if (storageFailed) return [];
    throw error;
  });
  if (storageFailed) return { ok: false, error: t("eraseStorageFailed") } as const;
  if (held) return { ok: false, error: t("legalHoldBlocksErase"), legalHold: true } as const;
  if (deleted === null) return { ok: false, error: t("eraseBusy") } as const;

  if (deleted) {
    const externalInterviewResources = linkedInterviews.reduce(
      (count, interview) =>
        count +
        Number(Boolean(interview.gcalEventId)) +
        Number(Boolean(interview.outlookEventId)) +
        Number(Boolean(interview.teamsMeetingId)) +
        Number(Boolean(interview.zoomMeetingId)) +
        Number(Boolean(interview.jitsiRoom)) +
        Number(Boolean(interview.calBookingUid)),
      0,
    );
    return {
      ok: true,
      stats: {
        applications: applicationIds.length,
        candidateFiles: owned.stats.candidateFiles!,
        legacyMessages: owned.stats.legacyMessages!,
        mailAttachments: owned.stats.mailAttachments!,
        mailMessages: owned.stats.mailMessages!,
        mailThreads: owned.stats.mailThreads!,
        documents: owned.stats.documents!,
        documentVersions: owned.stats.documentVersions!,
        signatureArtifacts: owned.stats.signatureArtifacts!,
        savedSignatures: owned.stats.savedSignatures!,
        interviews: linkedInterviews.length,
        externalInterviewResources,
        externalSignatureRequests: activeExternalSignatures.length,
        storageObjects: storageKeys.size,
        durationMs: Date.now() - purgeStartedAt,
      },
    } as const;
  }
  return { ok: false, error: t("candidateNotFoundInTrash") } as const;
}

/** @deprecated Use `trashCandidate`. Kept as an alias for older callers. */
export async function deleteCandidate(
  candidateId: string,
  _processedBy?: string,
) {
  void _processedBy;
  return trashCandidate(candidateId);
}

// ── Duplicate detection helpers ──────────────────────────────────────────────

export type SuspectCandidate = {
  candidateId: string;
  fullName: string;
  email: string;
  confidence: "high" | "medium";
  reasons: DuplicateReason[];
};

/**
 * Candidates that share an email, phone, profile link or full name with this
 * one (see `assessDuplicate`), without AI. Used for the profile banner. Pairs
 * marked "not a duplicate" and candidates outside the caller's role scope never
 * appear.
 */
export async function findSuspectDuplicates(
  candidateId: string,
  workspaceId: string,
): Promise<SuspectCandidate[]> {
  const actor = await resolveSearchActor();
  if (actor.workspaceId !== workspaceId) return [];

  const found = await findDuplicateSuspects({
    workspaceId,
    candidateId,
    scope: candidateScopeSql(actor, candidates.id),
  });
  return (found?.suspects ?? []).map(({ candidate, assessment }) => ({
    candidateId: candidate.id,
    fullName: `${candidate.firstName} ${candidate.lastName}`,
    email: candidate.email,
    confidence: assessment.confidence,
    reasons: assessment.reasons,
  }));
}
