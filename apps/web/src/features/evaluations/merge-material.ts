import "server-only";

import { and, eq, inArray, sql } from "drizzle-orm";

import { aiEvaluationRevisions, aiEvaluations } from "@harly/db";

import { MATERIAL_CHANGED } from "@/lib/evaluation/score-facts";

type Tx = Parameters<Parameters<typeof import("@harly/db").db.transaction>[0]>[0];

/**
 * What an evaluator reads about a person, apart from their answers, which stay
 * with each application: headline, skills, years and the latest resume. Name and
 * location are never sent to a model, so they are not part of it.
 */
export async function evaluationMaterial(tx: Tx, workspaceId: string, candidateId: string): Promise<string> {
  const rows = (await tx.execute(sql`
    select json_build_array(
      c.headline,
      c.experience_years,
      (select json_agg(skill order by skill)
         from jsonb_array_elements_text(case when jsonb_typeof(c.skills) = 'array' then c.skills else '[]'::jsonb end) as skill),
      (select coalesce(f.content_hash, f.id::text) from candidate_files f
         where f.workspace_id = c.workspace_id and f.candidate_id = c.id
         order by f.created_at desc, f.id desc limit 1)
    )::text as material
    from candidates c where c.workspace_id = ${workspaceId} and c.id = ${candidateId}
  `)) as unknown as { material: string }[];
  return rows[0]?.material ?? "";
}

/**
 * Takes these applications' scores out of being current: the whole evaluation
 * is kept as an earlier run, and what is left says there is not enough to score
 * until somebody rates it again. Verdicts and reviews stay where they are.
 */
export async function retireScores(tx: Tx, workspaceId: string, applicationIds: readonly string[]): Promise<number> {
  if (applicationIds.length === 0) return 0;
  const current = await tx
    .select()
    .from(aiEvaluations)
    .where(
      and(
        eq(aiEvaluations.workspaceId, workspaceId),
        inArray(aiEvaluations.applicationId, [...applicationIds]),
        eq(aiEvaluations.evaluationStatus, "completed"),
      ),
    )
    .for("update");
  for (const evaluation of current) {
    const [latest] = await tx
      .select({ revision: sql<number>`coalesce(max(${aiEvaluationRevisions.revision}), 0)::int` })
      .from(aiEvaluationRevisions)
      .where(eq(aiEvaluationRevisions.evaluationId, evaluation.id));
    await tx.insert(aiEvaluationRevisions).values({
      evaluationId: evaluation.id,
      workspaceId,
      applicationId: evaluation.applicationId,
      revision: latest!.revision + 1,
      snapshot: JSON.parse(JSON.stringify(evaluation)) as Record<string, unknown>,
    });
    await tx
      .update(aiEvaluations)
      .set({
        evaluationStatus: MATERIAL_CHANGED,
        score: null,
        reviewedScore: null,
        recommendation: "needs_information",
        requiresHumanReview: true,
        updatedAt: new Date(),
      })
      .where(eq(aiEvaluations.id, evaluation.id));
  }
  return current.length;
}
