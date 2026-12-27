/**
 * What of an automated evaluation goes into the candidate's export. Guidance
 * written for evaluators never does. When the criteria version had private
 * criteria, the free texts (which can paraphrase that guidance) are left out;
 * each criterion keeps its name, result, the candidate's own quoted words and
 * dates.
 */
import { readVerdictStatus } from "@/lib/evaluation/projection";

export const OMITTED_TEXT_NOTE = "Commentary is left out of this export. Each criterion and its result are listed.";

type Row = Record<string, unknown>;

const isRow = (value: unknown): value is Row =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** Criteria as stored on an evaluation: only the listed fields leave. */
function criterionResults(value: unknown) {
  if (!Array.isArray(value)) return value;
  return value.filter(isRow).map((criterion) => ({
    label: criterion.label ?? null,
    status: readVerdictStatus(criterion.status as string | null | undefined),
    score: typeof criterion.score === "number" ? criterion.score : null,
    evidence: typeof criterion.evidence === "string" ? criterion.evidence : null,
    ...(criterion.lastEvidenceDate ? { lastEvidenceDate: criterion.lastEvidenceDate } : {}),
  }));
}

export function withoutCommentary<T extends Row>(evaluation: T): T {
  const out: Row = {
    ...evaluation,
    summary: null,
    strengths: [],
    gaps: [],
    criteria: criterionResults(evaluation.criteria),
    criterionDetailsSnapshot: criterionResults(evaluation.criterionDetailsSnapshot),
    textOmitted: OMITTED_TEXT_NOTE,
  };
  return out as T;
}

/** A rubric snapshot without the guidance of any criterion. */
function withoutGuidance(snapshot: unknown) {
  if (!isRow(snapshot) || !Array.isArray(snapshot.criteria)) return snapshot;
  return {
    ...snapshot,
    criteria: snapshot.criteria.map((criterion) => {
      if (!isRow(criterion)) return criterion;
      const shown = { ...criterion };
      delete shown.description;
      delete shown.anchors;
      return shown;
    }),
  };
}

/** A stored revision is a whole evaluation row, with its rubric and author. */
export function exportedRevision(snapshot: unknown, hasPrivateCriteria: (rubricId: unknown) => boolean) {
  if (!isRow(snapshot)) return snapshot;
  const shown: Row = { ...snapshot };
  delete shown.generatedById;
  if (!hasPrivateCriteria(snapshot.rubricId)) {
    if ("rubricSnapshot" in shown) shown.rubricSnapshot = withoutGuidance(shown.rubricSnapshot);
    return shown;
  }
  delete shown.rubricSnapshot;
  return withoutCommentary(shown);
}
