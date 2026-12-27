import "server-only";

import { and, asc, desc, eq, inArray } from "drizzle-orm";

import { db, evaluationCriteria, evaluationRubrics } from "@harly/db";

import {
  evaluationCriterionInputSchema,
  toEffectiveCriterion,
  type EffectiveRubricCriterion,
  type EvaluationCriterionInput,
} from "./rubric-schema";

/**
 * Criterion rows as the editor reads them, and the public view of a published
 * version. No session and no permission check: callers have already resolved the
 * workspace and the job. Scoring reads through `getPublishedRubric`.
 */

export type Criterion = EffectiveRubricCriterion & { position: number };

/** The only shape of a criterion that may reach a candidate. */
export type PublicCriterion = { label: string };

type CriterionRow = typeof evaluationCriteria.$inferSelect;

function fromRow(row: CriterionRow, position: number): Criterion {
  // Rows written before 0.7.0 are read as stored; they are not re-validated.
  return {
    ...toEffectiveCriterion({
      key: row.key,
      label: row.label,
      type: row.type as EvaluationCriterionInput["type"],
      importance: row.importance as EvaluationCriterionInput["importance"],
      weight: row.weight,
      aliases: Array.isArray(row.aliases) ? (row.aliases as string[]) : [],
      sourceProvenance:
        evaluationCriterionInputSchema.shape.sourceProvenance.safeParse(row.sourceProvenance ?? undefined).data,
      minimumValue: row.minimumValue,
      isKnockout: row.isKnockout,
      excluded: row.excluded,
      description: row.description,
      isPrivate: row.isPrivate ?? false,
      assessedIn: row.assessedIn ?? "both",
      anchors: row.anchors,
      questionKey: row.questionKey,
    }),
    position,
  };
}

/** The criteria of each rubric, in the order the recruiter gave them. */
export async function loadRubricCriteria(
  rubricIds: string[],
  database: Pick<typeof db, "select"> = db,
): Promise<Map<string, Criterion[]>> {
  const byRubric = new Map<string, Criterion[]>(rubricIds.map((id) => [id, []]));
  if (rubricIds.length === 0) return byRubric;
  const rows = await database
    .select()
    .from(evaluationCriteria)
    .where(inArray(evaluationCriteria.rubricId, rubricIds))
    .orderBy(asc(evaluationCriteria.position), asc(evaluationCriteria.createdAt), asc(evaluationCriteria.key));
  for (const row of rows) {
    const list = byRubric.get(row.rubricId)!;
    list.push(fromRow(row, list.length));
  }
  return byRubric;
}

async function currentPublished(
  workspaceId: string,
  jobId: string,
  database: Pick<typeof db, "select">,
) {
  const [rubric] = await database
    .select({
      id: evaluationRubrics.id,
      version: evaluationRubrics.version,
      publishCriteria: evaluationRubrics.publishCriteria,
    })
    .from(evaluationRubrics)
    .where(
      and(
        eq(evaluationRubrics.workspaceId, workspaceId),
        eq(evaluationRubrics.jobId, jobId),
        eq(evaluationRubrics.status, "published"),
      ),
    )
    .orderBy(desc(evaluationRubrics.version))
    .limit(1);
  return rubric ?? null;
}

/**
 * What a candidate may be told a job is scored on: nothing unless the published
 * version opted in, never a private criterion, and never a disqualifier (its
 * label alone would read as something the job asks for).
 */
export async function getPublicCriteria(
  jobId: string,
  options: { workspaceId: string; database?: typeof db },
): Promise<PublicCriterion[]> {
  const database = options.database ?? db;
  const rubric = await currentPublished(options.workspaceId, jobId, database);
  if (!rubric?.publishCriteria) return [];
  const criteria = await loadRubricCriteria([rubric.id], database);
  return criteria
    .get(rubric.id)!
    .filter((criterion) => !criterion.isPrivate && !criterion.excluded)
    .map((criterion) => ({ label: criterion.label }));
}
