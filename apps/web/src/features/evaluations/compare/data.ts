import "server-only";

import { createHash } from "node:crypto";
import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";

import {
  aiEvaluations,
  applications,
  candidates,
  db,
  evaluationRubrics,
  hiringDecisions,
  jobStages,
  scorecards,
  user,
} from "@harly/db";

import { redactText } from "@/features/candidates/anonymize";
import { hiddenScoreApplicationIds } from "@/features/evaluations/blind";
import { loadRubricCriteria, type Criterion } from "@/features/evaluations/published-criteria";
import { resumeChangedSince } from "@/features/evaluations/resume-changed";
import { loadScoreFacts, REVIEWABLE_RUBRIC_STATUSES } from "@/features/evaluations/score-facts";
import { structuredEntries } from "@/features/evaluations/scorecard-entries";
import { loadEvaluationDetails } from "@/features/evaluations/view";
import { rejectionReasonLabels } from "@/features/rejection-reasons/data";
import { scorecardVisibilitySql } from "@/features/scorecards/visibility";
import { resolveSearchActor } from "@/features/search/workspace-search";
import { requireJobPermission } from "@/features/workspaces/permissions-server";
import { getWorkspaceAiStatus } from "@/lib/ai/config";
import { criterionChanged } from "@/lib/evaluation/review-model";
import { MATERIAL_CHANGED } from "@/lib/evaluation/score-facts";
import { seesPrivateCriteria } from "@/features/workspaces/connection-view";

import {
  MAX_COMPARED,
  RATING_SPREAD,
  type Cell,
  type ComparedCriterion,
  type ComparedPerson,
  type Comparison,
  type Rating,
  type SnapshotRow,
} from "./shared";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const meaning = (c: Criterion) => ({
  label: c.label,
  type: c.type,
  description: c.description ?? null,
  minimumValue: c.minimumValue ?? null,
  excluded: c.excluded ?? false,
});

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/**
 * Applications of one job side by side, in the order asked for. Nothing is
 * ranked, totalled or recommended. Enforces job permission and scope, blind
 * feedback, private criteria and review without names itself.
 */
export async function loadComparison(jobId: string, requested: readonly string[]): Promise<Comparison> {
  const context = await requireJobPermission("candidates:view", jobId);
  const workspaceId = context.organization.id;
  const actor = await resolveSearchActor();
  const seesPrivate = seesPrivateCriteria(actor.permissions);
  const asked = [...new Set(requested)].filter((id) => UUID.test(id));

  const found = asked.length
    ? await db
        .select({
          applicationId: applications.id,
          candidateId: candidates.id,
          firstName: candidates.firstName,
          lastName: candidates.lastName,
          stage: jobStages.name,
        })
        .from(applications)
        .innerJoin(
          candidates,
          and(
            eq(candidates.id, applications.candidateId),
            eq(candidates.workspaceId, workspaceId),
            isNull(candidates.deletedAt),
            isNull(candidates.anonymizedAt),
          ),
        )
        .leftJoin(jobStages, eq(jobStages.id, applications.currentStageId))
        .where(
          and(
            eq(applications.workspaceId, workspaceId),
            eq(applications.jobId, jobId),
            inArray(applications.id, asked),
          ),
        )
    : [];
  const ordered = asked.flatMap((id) => found.filter((row) => row.applicationId === id));
  const rows = ordered.slice(0, MAX_COMPARED);
  const ids = rows.map((row) => row.applicationId);
  if (ids.length === 0) {
    return { jobId, people: [], criteria: [], mixedVersions: false, truncated: false };
  }

  const viewer = { workspaceId, userId: actor.userId, permissions: actor.permissions };
  const [hidden, ai, visible] = await Promise.all([
    hiddenScoreApplicationIds(viewer, ids),
    getWorkspaceAiStatus(workspaceId),
    scorecardVisibilitySql(viewer),
  ]);
  const masked = ai.resumeAnonymization;
  const shown = ids.filter((id) => !hidden.has(id));

  const [details, facts, newerResume, cards, rubrics, decisionRows, reasons, retired] = await Promise.all([
    loadEvaluationDetails(workspaceId, shown, { permissions: actor.permissions }),
    loadScoreFacts(workspaceId, shown),
    resumeChangedSince(workspaceId, shown),
    db
      .select({
        id: scorecards.id,
        applicationId: scorecards.applicationId,
        authorId: scorecards.authorId,
        author: user.name,
        rating: scorecards.rating,
        criteria: scorecards.criteria,
        rubricId: scorecards.rubricId,
      })
      .from(scorecards)
      .innerJoin(user, eq(user.id, scorecards.authorId))
      .where(and(eq(scorecards.workspaceId, workspaceId), inArray(scorecards.applicationId, ids), visible))
      .orderBy(asc(scorecards.createdAt), asc(scorecards.id)),
    db
      .select({ id: evaluationRubrics.id, version: evaluationRubrics.version, status: evaluationRubrics.status })
      .from(evaluationRubrics)
      .where(and(eq(evaluationRubrics.workspaceId, workspaceId), eq(evaluationRubrics.jobId, jobId))),
    db
      .select({ decision: hiringDecisions, by: user.name })
      .from(hiringDecisions)
      .leftJoin(user, eq(user.id, hiringDecisions.decidedById))
      .where(and(eq(hiringDecisions.workspaceId, workspaceId), inArray(hiringDecisions.applicationId, ids)))
      .orderBy(desc(hiringDecisions.createdAt), desc(hiringDecisions.id)),
    rejectionReasonLabels(workspaceId),
    db
      .select({ applicationId: aiEvaluations.applicationId })
      .from(aiEvaluations)
      .where(
        and(
          eq(aiEvaluations.workspaceId, workspaceId),
          inArray(aiEvaluations.applicationId, ids),
          eq(aiEvaluations.evaluationStatus, MATERIAL_CHANGED),
        ),
      ),
  ]);

  const published = rubrics.filter((r) => REVIEWABLE_RUBRIC_STATUSES.includes(r.status)).sort((a, b) => a.version - b.version);
  const criteriaOf = published.length ? await loadRubricCriteria(published.map((r) => r.id)) : new Map<string, Criterion[]>();

  // One row for each distinct wording of a criterion across versions.
  const variants = new Map<string, { criterion: Criterion; versions: number[] }[]>();
  for (const rubric of published) {
    for (const criterion of criteriaOf.get(rubric.id) ?? []) {
      const list = variants.get(criterion.key) ?? [];
      variants.set(criterion.key, list);
      const same = list.find((entry) => !criterionChanged(meaning(entry.criterion), meaning(criterion)));
      if (same) same.versions.push(rubric.version);
      else list.push({ criterion, versions: [rubric.version] });
    }
  }
  const versionById = new Map(published.map((r) => [r.id, r.version]));
  const rowId = (key: string, version: number | null) => {
    const list = variants.get(key) ?? [];
    const index = list.findIndex((entry) => version !== null && entry.versions.includes(version));
    return `${key}#${Math.max(0, index)}`;
  };

  const table = new Map<string, ComparedCriterion>();
  const cell = (id: string, applicationId: string): Cell => {
    const [key, index] = [id.slice(0, id.lastIndexOf("#")), Number(id.slice(id.lastIndexOf("#") + 1))];
    let row = table.get(id);
    if (!row) {
      const variant = variants.get(key)?.[index];
      row = {
        id,
        label: variant?.criterion.label ?? key,
        private: variant?.criterion.isPrivate ?? false,
        versions: (variants.get(key)?.length ?? 0) > 1 ? variant!.versions : null,
        cells: {},
      };
      table.set(id, row);
    }
    return (row.cells[applicationId] ??= { verdict: null, reviewed: false, quote: null, ratings: [], spread: false });
  };

  const identity = new Map(rows.map((row) => [row.applicationId, row]));
  const clean = (text: string | null, applicationId: string) =>
    masked ? redactText(text, identity.get(applicationId)!) : text;

  for (const [applicationId, detail] of details) {
    for (const criterion of detail.criteria) {
      if (criterion.private && !seesPrivate) continue;
      const target = cell(rowId(criterion.key, detail.version), applicationId);
      target.verdict = criterion.status;
      target.reviewed = criterion.reviews.length > 0;
      target.quote = clean(criterion.quote, applicationId);
    }
  }
  for (const card of cards) {
    const applicationId = card.applicationId!;
    const version = card.rubricId ? (versionById.get(card.rubricId) ?? null) : null;
    for (const entry of structuredEntries(card.criteria, seesPrivate)) {
      if (entry.rating === undefined) continue;
      const id = rowId(entry.key!, version);
      if (!seesPrivate && variants.get(entry.key!)?.some((v) => v.criterion.isPrivate)) continue;
      const target = cell(id, applicationId);
      const row = table.get(id)!;
      if (row.label === entry.key) row.label = entry.label;
      // One rating per person: their latest.
      target.ratings = [...target.ratings.filter((r) => r.rater !== card.author), { rater: card.author, rating: entry.rating }];
    }
  }
  const spreadOf = (ratings: Rating[]) =>
    ratings.length > 1 &&
    Math.max(...ratings.map((r) => r.rating)) - Math.min(...ratings.map((r) => r.rating)) >= RATING_SPREAD;

  // Order of the latest version, not of any person's result.
  const position = new Map<string, number>();
  for (const rubric of published) {
    for (const [index, criterion] of (criteriaOf.get(rubric.id) ?? []).entries()) {
      position.set(rowId(criterion.key, rubric.version), index);
    }
  }
  const criteria = [...table.values()].sort(
    (a, b) => (position.get(a.id) ?? 999) - (position.get(b.id) ?? 999) || a.id.localeCompare(b.id),
  );
  for (const row of criteria) {
    for (const person of rows) {
      const value = row.cells[person.applicationId];
      if (value) value.spread = spreadOf(value.ratings);
      else {
        const version = details.get(person.applicationId)?.version ?? null;
        const list = variants.get(row.id.slice(0, row.id.lastIndexOf("#")));
        const has = version === null || list?.[Number(row.id.slice(row.id.lastIndexOf("#") + 1))]?.versions.includes(version);
        row.cells[person.applicationId] = has ? { verdict: null, reviewed: false, quote: null, ratings: [], spread: false } : null;
      }
    }
  }

  // A decision's reason is an opinion: withheld like the ones it rests on.
  const ownCards = new Set(cards.filter((c) => c.authorId === actor.userId).map((c) => c.applicationId));
  const restricted = (applicationId: string) => hidden.has(applicationId) || (visible !== undefined && !ownCards.has(applicationId));

  const people: ComparedPerson[] = rows.map((row, index) => {
    const id = row.applicationId;
    const detail = details.get(id);
    const person = {
      applicationId: id,
      candidateId: row.candidateId,
      name: masked ? `#${index + 1}` : `${row.firstName} ${row.lastName}`.trim(),
      masked,
      stage: row.stage,
      hidden: hidden.has(id),
      version: detail?.version ?? null,
      facts: facts.get(id) ?? null,
      materialChanged: retired.some((r) => r.applicationId === id),
      resumeChanged: newerResume.has(id),
      overall: cards.filter((card) => card.applicationId === id).map((card) => ({ rater: card.author, rating: card.rating })),
    };
    const seen = criteria.map((c) => c.cells[id] && { id: c.id, label: c.label, cell: c.cells[id] });
    return {
      ...person,
      digest: hash([person.hidden, person.version, person.facts, person.materialChanged, person.resumeChanged, person.overall, seen]),
      decisions: decisionRows
        .filter((entry) => entry.decision.applicationId === id)
        .map(({ decision, by }) => {
          const snapshot = decision.snapshot as { rows?: SnapshotRow[] } | null;
          const withheld = restricted(id);
          return {
            id: decision.id,
            outcome: decision.outcome,
            rationale: withheld ? null : clean(decision.rationale, id),
            reason: decision.rejectionReasonCode ? (reasons.get(decision.rejectionReasonCode) ?? decision.rejectionReasonCode) : null,
            by,
            at: decision.createdAt.toISOString(),
            seen: withheld ? [] : (snapshot?.rows ?? []).filter((entry) => seesPrivate || !entry.private),
          };
        }),
    };
  });

  return {
    jobId,
    people,
    criteria,
    mixedVersions: new Set(people.map((p) => p.version).filter((v) => v !== null)).size > 1,
    truncated: ordered.length > rows.length,
  };
}
