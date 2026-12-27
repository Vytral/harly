import "server-only";

import { and, eq, inArray, isNull, sql } from "drizzle-orm";

import { applications, candidateDuplicateDismissals, candidates, db, jobs } from "@harly/db";

import {
  ACCENT_FROM,
  ACCENT_TO,
  assessDuplicate,
  type DuplicateAssessment,
} from "@/features/candidates/duplicate-signals";
import { candidateScopeSql, jobScopeSql } from "@/features/search/scope";
import { resolveSearchActor } from "@/features/search/workspace-search";
import { requirePermission } from "@/features/workspaces/permissions-server";

export const DUPLICATE_PAIRS_LIMIT = 100;
/** Records compared per shared value: a switchboard number is not evidence. */
const GROUP_LIMIT = 10;

export type DuplicatePerson = {
  id: string;
  fullName: string;
  email: string;
  phone: string | null;
  location: string | null;
  headline: string | null;
  createdAt: string;
  /** Newest first, only jobs the viewer can see, the first three. */
  jobs: string[];
};

export type DuplicatePair = {
  first: DuplicatePerson;
  second: DuplicatePerson;
  assessment: DuplicateAssessment;
};

export type DuplicatePairs = { pairs: DuplicatePair[]; more: boolean };

const folded = (column: unknown) => sql`translate(lower(btrim(${column})), ${ACCENT_FROM}, ${ACCENT_TO})`;

/**
 * Pairs of the workspace that share an email, phone, profile link or full name,
 * strongest first. The database finds the shared values; `assessDuplicate`, the
 * rule every suggestion uses, decides. Pairs marked "not the same person" and
 * anonymized or deleted records are left out, and a role limited to some jobs
 * only compares the candidates it can see.
 */
export async function listDuplicatePairs(): Promise<DuplicatePairs> {
  await requirePermission("candidates:view");
  await requirePermission("candidates:edit");
  const actor = await resolveSearchActor();
  const workspaceId = actor.workspaceId;

  const lowered = sql`lower(${candidates.email})`;
  const domain = sql`split_part(${lowered}, '@', 2)`;
  const local = sql`split_part(split_part(${lowered}, '@', 1), '+', 1)`;
  const scope = candidateScopeSql(actor, candidates.id);

  const found = (await db.execute(sql`
    with keyed as (
      select ${candidates.id} as id, v.kind, v.key
      from ${candidates}
      cross join lateral (values
        ('email', case when ${domain} in ('gmail.com', 'googlemail.com')
          then replace(${local}, '.', '') || '@gmail.com' else ${local} || '@' || ${domain} end),
        ('phone', case when length(regexp_replace(${candidates.phone}, '\\D', '', 'g')) >= 7
          then right(regexp_replace(${candidates.phone}, '\\D', '', 'g'), 8) end),
        ('linkedin', lower(substring(${candidates.linkedinUrl} from 'linkedin\\.com/(?:in|pub)/([^/?#[:space:]]+)'))),
        ('github', lower(substring(${candidates.githubUrl} from 'github\\.com/([^/?#[:space:]]+)'))),
        ('name', case when btrim(${candidates.firstName}) <> '' and btrim(${candidates.lastName}) <> ''
          then least(${folded(candidates.firstName)}, ${folded(candidates.lastName)}) || ' ' || greatest(${folded(candidates.firstName)}, ${folded(candidates.lastName)}) end)
      ) as v(kind, key)
      where ${candidates.workspaceId} = ${workspaceId}
        and ${candidates.deletedAt} is null
        and ${candidates.anonymizedAt} is null
        and ${scope ?? sql`true`}
        and v.key is not null
    ),
    shared as (
      select kind, (array_agg(id order by id))[1:${sql.raw(String(GROUP_LIMIT))}] as ids
      from keyed group by kind, key having count(*) > 1
    ),
    pairs as (
      select a.id as first, b.id as second,
        bool_or(shared.kind <> 'name') as strong, count(*) as signals
      from shared, unnest(shared.ids) as a(id), unnest(shared.ids) as b(id)
      where a.id < b.id
      group by a.id, b.id
    )
    select first, second from pairs
    where not exists (
      select 1 from ${candidateDuplicateDismissals} d
      where d.workspace_id = ${workspaceId}
        and d.candidate_a_id = pairs.first and d.candidate_b_id = pairs.second
    )
    order by strong desc, signals desc, first, second
    limit ${DUPLICATE_PAIRS_LIMIT + 1}
  `)) as unknown as Array<{ first: string; second: string }>;

  const shown = [...found].slice(0, DUPLICATE_PAIRS_LIMIT);
  if (shown.length === 0) return { pairs: [], more: false };

  const ids = [...new Set(shown.flatMap((pair) => [pair.first, pair.second]))];
  const [rows, applied] = await Promise.all([
    db
      .select({
        id: candidates.id,
        firstName: candidates.firstName,
        lastName: candidates.lastName,
        email: candidates.email,
        phone: candidates.phone,
        location: candidates.location,
        headline: candidates.headline,
        linkedinUrl: candidates.linkedinUrl,
        githubUrl: candidates.githubUrl,
        createdAt: candidates.createdAt,
      })
      .from(candidates)
      .where(
        and(
          eq(candidates.workspaceId, workspaceId),
          inArray(candidates.id, ids),
          isNull(candidates.deletedAt),
          isNull(candidates.anonymizedAt),
        ),
      ),
    db
      .select({ candidateId: applications.candidateId, jobTitle: jobs.title })
      .from(applications)
      .innerJoin(jobs, and(eq(jobs.id, applications.jobId), isNull(jobs.deletedAt), jobScopeSql(actor)))
      .where(and(eq(applications.workspaceId, workspaceId), inArray(applications.candidateId, ids)))
      .orderBy(sql`${applications.appliedAt} desc`),
  ]);
  const byId = new Map(rows.map((row) => [row.id, row]));
  const jobsOf = new Map<string, string[]>();
  for (const row of applied) {
    const list = jobsOf.get(row.candidateId) ?? [];
    if (list.length < 3) jobsOf.set(row.candidateId, [...list, row.jobTitle]);
  }
  const person = (row: (typeof rows)[number]): DuplicatePerson => ({
    id: row.id,
    fullName: `${row.firstName} ${row.lastName}`.trim(),
    email: row.email,
    phone: row.phone,
    location: row.location,
    headline: row.headline,
    createdAt: row.createdAt.toISOString(),
    jobs: jobsOf.get(row.id) ?? [],
  });

  const pairs = shown.flatMap(({ first, second }): DuplicatePair[] => {
    const a = byId.get(first);
    const b = byId.get(second);
    const assessment = a && b ? assessDuplicate(a, b) : null;
    if (!a || !b || !assessment) return [];
    // The older record first: it is the one kept unless the person swaps them.
    const [older, newer] = a.createdAt <= b.createdAt ? [a, b] : [b, a];
    return [{ first: person(older), second: person(newer), assessment }];
  });
  return { pairs, more: found.length > DUPLICATE_PAIRS_LIMIT };
}
