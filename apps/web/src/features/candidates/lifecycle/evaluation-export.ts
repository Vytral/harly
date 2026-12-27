/**
 * What of an automated evaluation goes into the candidate's export. Whether
 * its free text can repeat private guidance is decided by
 * `shareableEvaluationText`, as for every other reader. Where it is withheld,
 * each criterion still carries its name, result and the candidate's own quoted
 * words, and the entry says that commentary was left out.
 */
import { shareableEvaluationText } from "@/features/evaluations/shareable-text";
import { readVerdictStatus } from "@/lib/evaluation/projection";

export const OMITTED_TEXT_NOTE = "Commentary is left out of this export. Each criterion and its result are listed.";

type Row = Record<string, unknown>;

/** Criteria as stored on an evaluation: only the listed fields leave. */
const results = (value: unknown) =>
  (Array.isArray(value) ? (value as Row[]) : []).map((criterion) => ({
    key: criterion.key,
    label: criterion.label,
    status: readVerdictStatus(criterion.status as string | undefined),
    score: criterion.score ?? null,
    evidence: criterion.evidence ?? null,
    ...(criterion.lastEvidenceDate ? { lastEvidenceDate: criterion.lastEvidenceDate } : {}),
  }));

export async function exportedEvaluations<T extends { rubricId: string | null }>(rows: T[]) {
  const shareable = await shareableEvaluationText(rows, "candidate_export");
  return shareable.map((row, index) => {
    const original = rows[index]!;
    const { rubricId, ...shown } = row as T & Row;
    void rubricId;
    if (row === original) return shown as Row;
    return {
      ...shown,
      ...("criteria" in original ? { criteria: results((original as Row).criteria) } : {}),
      ...("status" in shown ? { status: readVerdictStatus(shown.status as string) } : {}),
      textOmitted: OMITTED_TEXT_NOTE,
    } as Row;
  });
}

/** A stored revision is a whole evaluation row: never with who generated it. */
export async function exportedSnapshots(snapshots: unknown[]) {
  const rows = snapshots.map((snapshot) => {
    const { generatedById, ...shown } = (snapshot ?? {}) as Row;
    void generatedById;
    return shown as Row & { rubricId: string | null };
  });
  const rubricIds = rows.map((row) => row.rubricId);
  return (await exportedEvaluations(rows)).map((row, index) => ({ ...row, rubricId: rubricIds[index] }));
}
