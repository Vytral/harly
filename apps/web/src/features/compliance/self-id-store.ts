import "server-only";

import { and, eq } from "drizzle-orm";

import { candidateDemographics, db } from "@harly/db";

import type { SelfIdDemographics } from "./self-id-form";

type Database = Pick<typeof db, "insert" | "delete">;

/**
 * Store a candidate's voluntary self-identification answers.
 *
 * They live only in `candidate_demographics`, one row per candidate, apart from
 * the application: nothing that shows or scores an application reads this
 * table. The diversity report aggregates it with small groups suppressed. A
 * later self-identification replaces the earlier one; `consentAt` records when
 * the candidate shared it.
 */
export async function recordSelfIdentification(
  input: {
    workspaceId: string;
    candidateId: string;
    demographics: SelfIdDemographics;
    consentAt?: Date;
  },
  database: Database = db,
) {
  const consentAt = input.consentAt ?? new Date();
  const values = {
    gender: input.demographics.gender,
    ethnicity: input.demographics.ethnicity,
    disability: input.demographics.disability,
    veteranStatus: input.demographics.veteranStatus,
    consentAt,
    source: "self_reported" as const,
    updatedAt: consentAt,
  };
  await database
    .insert(candidateDemographics)
    .values({ workspaceId: input.workspaceId, candidateId: input.candidateId, ...values })
    .onConflictDoUpdate({ target: candidateDemographics.candidateId, set: values });
}

/** Remove a candidate's self-identification answers (erasure, withdrawal of consent). */
export async function deleteSelfIdentification(
  input: { workspaceId: string; candidateId: string },
  database: Database = db,
) {
  await database
    .delete(candidateDemographics)
    .where(
      and(
        eq(candidateDemographics.workspaceId, input.workspaceId),
        eq(candidateDemographics.candidateId, input.candidateId),
      ),
    );
}
