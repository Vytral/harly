import "server-only";

import {
  type AnyColumn,
  type SQL,
  and,
  eq,
  isNull,
  ne,
  notExists,
  or,
  sql,
} from "drizzle-orm";

import { candidateDuplicateDismissals, candidates, db } from "@harly/db";

import {
  ACCENT_FROM,
  ACCENT_TO,
  assessDuplicate,
  type DuplicateAssessment,
  escapeLikePattern,
  nameTokens,
  normalizeGithubUrl,
  normalizeLinkedinUrl,
  phoneKey,
  normalizeEmail,
} from "@/features/candidates/duplicate-signals";

/** The candidate columns the duplicate rule reads. */
const identityColumns = {
  id: candidates.id,
  firstName: candidates.firstName,
  lastName: candidates.lastName,
  email: candidates.email,
  phone: candidates.phone,
  location: candidates.location,
  headline: candidates.headline,
  skills: candidates.skills,
  linkedinUrl: candidates.linkedinUrl,
  githubUrl: candidates.githubUrl,
};

export type DuplicateCandidateRow = {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string | null;
  location: string | null;
  headline: string | null;
  skills: unknown;
  linkedinUrl: string | null;
  githubUrl: string | null;
};

export type DuplicateSuspect = {
  candidate: DuplicateCandidateRow;
  assessment: DuplicateAssessment;
};

const folded = (column: AnyColumn | SQL) =>
  sql`translate(lower(${column}), ${ACCENT_FROM}, ${ACCENT_TO})`;

/** SQL twin of `normalizeEmail`, so identical mailboxes are found by the database. */
function emailKeySql(column: AnyColumn) {
  const lowered = sql`lower(${column})`;
  const domain = sql`split_part(${lowered}, '@', 2)`;
  const local = sql`split_part(split_part(${lowered}, '@', 1), '+', 1)`;
  return sql`case when ${domain} in ('gmail.com', 'googlemail.com')
    then replace(${local}, '.', '') || '@gmail.com'
    else ${local} || '@' || ${domain} end`;
}

/**
 * Other candidates in the workspace that may be the same person as
 * `candidateId`, strongest first, each with the reasons it matched. The
 * database narrows the field to rows sharing an email, phone, profile link or
 * every word of the full name; `assessDuplicate` then decides, so a shared
 * first or last name alone never produces a suggestion. Pairs marked "not a
 * duplicate" are left out. `scope` limits the rows the caller may see.
 */
export async function findDuplicateSuspects(input: {
  workspaceId: string;
  candidateId: string;
  scope?: SQL;
  limit?: number;
}): Promise<{ target: DuplicateCandidateRow; suspects: DuplicateSuspect[] } | null> {
  const [target] = await db
    .select(identityColumns)
    .from(candidates)
    .where(
      and(
        eq(candidates.workspaceId, input.workspaceId),
        eq(candidates.id, input.candidateId),
        isNull(candidates.deletedAt),
      ),
    )
    .limit(1);
  if (!target) return null;

  const clauses: SQL[] = [];
  const email = normalizeEmail(target.email);
  if (email) clauses.push(sql`${emailKeySql(candidates.email)} = ${email}`);
  const phone = phoneKey(target.phone);
  if (phone) {
    clauses.push(
      sql`right(regexp_replace(coalesce(${candidates.phone}, ''), '\\D', '', 'g'), 8) = ${phone}`,
    );
  }
  const linkedin = normalizeLinkedinUrl(target.linkedinUrl);
  if (linkedin) {
    clauses.push(
      sql`lower(substring(${candidates.linkedinUrl} from 'linkedin\\.com/(?:in|pub)/([^/?#[:space:]]+)')) = ${linkedin}`,
    );
  }
  const github = normalizeGithubUrl(target.githubUrl);
  if (github) {
    clauses.push(
      sql`lower(substring(${candidates.githubUrl} from 'github\\.com/([^/?#[:space:]]+)')) = ${github}`,
    );
  }
  const words = nameTokens(target.firstName, target.lastName);
  if (words) {
    const haystack = folded(sql`${candidates.firstName} || ' ' || ${candidates.lastName}`);
    const everyWord = words.map(
      (word) => sql`${haystack} like ${`%${escapeLikePattern(word)}%`} escape '\\'`,
    );
    clauses.push(sql`(${sql.join(everyWord, sql` and `)})`);
  }
  if (clauses.length === 0) return { target, suspects: [] };

  const notDismissed = notExists(
    db
      .select({ one: sql`1` })
      .from(candidateDuplicateDismissals)
      .where(
        and(
          eq(candidateDuplicateDismissals.workspaceId, input.workspaceId),
          or(
            and(
              eq(candidateDuplicateDismissals.candidateAId, candidates.id),
              eq(candidateDuplicateDismissals.candidateBId, input.candidateId),
            ),
            and(
              eq(candidateDuplicateDismissals.candidateAId, input.candidateId),
              eq(candidateDuplicateDismissals.candidateBId, candidates.id),
            ),
          ),
        ),
      ),
  );

  const rows = await db
    .select(identityColumns)
    .from(candidates)
    .where(
      and(
        eq(candidates.workspaceId, input.workspaceId),
        ne(candidates.id, input.candidateId),
        isNull(candidates.deletedAt),
        notDismissed,
        input.scope,
        or(...clauses),
      ),
    )
    .limit(100);

  const suspects = rows
    .flatMap((candidate) => {
      const assessment = assessDuplicate(target, candidate);
      return assessment ? [{ candidate, assessment }] : [];
    })
    .sort(
      (a, b) =>
        Number(b.assessment.confidence === "high") - Number(a.assessment.confidence === "high") ||
        b.assessment.reasons.length - a.assessment.reasons.length,
    )
    .slice(0, input.limit ?? 5);
  return { target, suspects };
}
