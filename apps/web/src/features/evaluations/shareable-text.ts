import "server-only";

import { and, eq, inArray, isNotNull, or } from "drizzle-orm";

import { db, evaluationCriteria } from "@harly/db";
import { seesPrivateCriteria } from "@/features/workspaces/connection-view";

/**
 * Who is about to read an evaluation's prose: a member, judged by their
 * permissions; `outside` for anything that writes to a candidate or leaves Harly
 * (email drafts, automation fields); or `candidate_export`, which keeps each
 * criterion's label and result (decision 12a) but never text that may carry
 * guidance.
 */
export type EvaluationViewer = "outside" | "candidate_export" | { permissions: readonly string[] };

/** Every field that can repeat or paraphrase a criterion, and its empty value. */
const BLANK = {
  summary: "",
  aiSummary: "",
  strengths: [],
  gaps: [],
  criteria: [],
  criterionDetailsSnapshot: null,
  missingReason: null,
  rubricSnapshot: null,
  // Derived from the criteria the version asked for, labels and synonyms included.
  candidateFactsSnapshot: null,
  skillProfilesSnapshot: null,
  evaluationMetadataSnapshot: null,
} as const;

/**
 * Evaluations as `viewer` may have them. The summary, strengths, gaps and
 * per-criterion notes are free text that can paraphrase private labels or
 * guidance, so they are blanked when the evaluated version has any and the
 * viewer could not read the criteria themselves (`jobs:view`). Score and
 * recommendation stay.
 */
export async function shareableEvaluationText<T extends { rubricId: string | null }>(
  evaluations: T[],
  viewer: EvaluationViewer,
  database: typeof db = db,
): Promise<T[]> {
  if (typeof viewer === "object" && seesPrivateCriteria(viewer.permissions)) return evaluations;
  const rubricIds = [...new Set(evaluations.flatMap((item) => (item.rubricId ? [item.rubricId] : [])))];
  if (rubricIds.length === 0) return evaluations;
  const rows = await database
    .select({ rubricId: evaluationCriteria.rubricId })
    .from(evaluationCriteria)
    .where(
      and(
        inArray(evaluationCriteria.rubricId, rubricIds),
        or(eq(evaluationCriteria.isPrivate, true), isNotNull(evaluationCriteria.description)),
      ),
    );
  const confidential = new Set(rows.map((row) => row.rubricId));
  return evaluations.map((item) => {
    if (!item.rubricId || !confidential.has(item.rubricId)) return item;
    // One criterion's row, exported: its label and its result, nothing else.
    if (viewer === "candidate_export" && "criterionKey" in item) {
      const { rubricId, evaluationId, label, status, score } = item as Record<string, unknown>;
      return { rubricId, evaluationId, label, status, score } as unknown as T;
    }
    const blanked: Record<string, unknown> = Object.fromEntries(
      Object.entries(BLANK).filter(([field]) => field in item),
    );
    if (viewer === "candidate_export" && "criteria" in item && Array.isArray(item.criteria)) {
      // The label and its result, not the key: a key is not part of either.
      blanked.criteria = item.criteria.map(({ label, status, score }) => ({ label, status, score }));
    }
    return { ...item, ...blanked };
  });
}
