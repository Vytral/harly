import "server-only";

import { and, eq, inArray, max } from "drizzle-orm";

import { db, talentConsents, type Candidate } from "@harly/db";

import { consentIsLive } from "@/features/candidates/retention-rules";

import { serializeCandidate } from "./service";

/**
 * The candidate as REST answers with it: what webhooks carry, plus what they
 * do not, the person's own words about availability and how long they agreed
 * to be kept.
 */
export async function presentCandidates(workspaceId: string, rows: Candidate[]) {
  const consents = rows.length
    ? await db
        .select({ candidateId: talentConsents.candidateId, expiresAt: max(talentConsents.expiresAt) })
        .from(talentConsents)
        .where(
          and(
            eq(talentConsents.workspaceId, workspaceId),
            inArray(talentConsents.candidateId, rows.map((row) => row.id)),
            consentIsLive('"talent_consents"'),
          ),
        )
        .groupBy(talentConsents.candidateId)
    : [];
  const expiry = new Map(consents.map((row) => [row.candidateId, row.expiresAt]));
  return rows.map((row) => ({
    ...serializeCandidate(row),
    availability: {
      earliestStartDate: row.earliestStartDate,
      noticePeriod: row.noticePeriod,
      interview: row.interviewAvailability,
    },
    talentConsentExpiresAt: expiry.get(row.id)?.toISOString() ?? null,
  }));
}

export const presentCandidate = async (workspaceId: string, row: Candidate) =>
  (await presentCandidates(workspaceId, [row]))[0]!;
