import "server-only";

import { shownSourceSql } from "@/features/applications/imported";
import { and, asc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";

import { applications, candidateTags, candidates, db, jobStages, jobs, user } from "@harly/db";

import type { FacetKey, FacetOption } from "@/features/filters/facet-keys";
import { rejectionReasonLabels } from "@/features/rejection-reasons/data";
import { rejectionReasonLabel } from "@/features/rejection-reasons/shared";
import {
  actorHasPermission,
  candidateScopeSql,
  jobScopeSql,
  type WorkspaceSearchActor,
} from "@/features/search/scope";

const LIMIT = 200;

const plain = (rows: { value: string | null }[]): FacetOption[] =>
  [...new Set(rows.map((row) => row.value?.trim()).filter((value): value is string => Boolean(value)))].map(
    (value) => ({ value, label: value }),
  );

/**
 * The values one filter offers, read when its pill opens. Each query is scoped
 * like the list itself, so an option never names something out of reach.
 */
export async function listCandidateFacet(
  actor: WorkspaceSearchActor,
  key: FacetKey,
): Promise<FacetOption[]> {
  if (!actorHasPermission(actor, "candidates:view")) return [];
  const workspaceId = actor.workspaceId;
  const liveJobs = and(eq(jobs.workspaceId, workspaceId), isNull(jobs.deletedAt), jobScopeSql(actor));
  const liveJob = and(eq(jobs.id, applications.jobId), liveJobs);
  const inWorkspace = eq(applications.workspaceId, workspaceId);

  switch (key) {
    case "dept":
      return plain(
        await db
          .selectDistinct({ value: jobs.department })
          .from(jobs)
          .where(and(liveJobs, isNotNull(jobs.department)))
          .orderBy(asc(jobs.department)),
      );
    case "role":
      return plain(
        await db.selectDistinct({ value: jobs.title }).from(jobs).where(liveJobs).orderBy(asc(jobs.title)),
      );
    case "job":
      return db
        .select({ value: jobs.id, label: jobs.title })
        .from(jobs)
        .where(liveJobs)
        .orderBy(asc(jobs.title));
    case "stage":
      return plain(
        await db
          .selectDistinct({ value: jobStages.name })
          .from(jobStages)
          .where(
            and(
              eq(jobStages.workspaceId, workspaceId),
              isNull(jobStages.archivedAt),
              jobScopeSql(actor)
                ? inArray(jobStages.jobId, db.select({ id: jobs.id }).from(jobs).where(liveJobs))
                : undefined,
            ),
          )
          .orderBy(asc(jobStages.name)),
      );
    case "source":
      return plain(
        await db
          .selectDistinct({ value: shownSourceSql() })
          .from(applications)
          .innerJoin(jobs, liveJob)
          .where(and(inWorkspace, isNotNull(applications.source)))
          .orderBy(asc(shownSourceSql())),
      );
    case "tag":
      return plain(
        await db
          .selectDistinct({ value: candidateTags.label })
          .from(candidateTags)
          .where(
            and(
              eq(candidateTags.workspaceId, workspaceId),
              candidateScopeSql(actor, candidateTags.candidateId),
            ),
          )
          .orderBy(asc(candidateTags.label)),
      );
    case "skill": {
      const rows = await db.execute<{ value: string }>(sql`
        select distinct skill.value from ${candidates}
        cross join lateral jsonb_array_elements_text(
          case when jsonb_typeof(${candidates.skills}) = 'array' then ${candidates.skills} else '[]'::jsonb end
        ) as skill(value)
        where ${and(
          eq(candidates.workspaceId, workspaceId),
          isNull(candidates.deletedAt),
          isNull(candidates.anonymizedAt),
          candidateScopeSql(actor, candidates.id),
        )}
        order by skill.value limit ${LIMIT}
      `);
      return plain([...rows]);
    }
    case "owner":
      return db
        .selectDistinct({ value: user.id, label: user.name })
        .from(applications)
        .innerJoin(jobs, liveJob)
        .innerJoin(user, eq(user.id, applications.ownerId))
        .where(inWorkspace)
        .orderBy(asc(user.name));
    case "reason": {
      const rows = await db
        .selectDistinct({ code: applications.rejectionReasonCode })
        .from(applications)
        .innerJoin(jobs, liveJob)
        .where(and(inWorkspace, isNotNull(applications.rejectionReasonCode)));
      const labels = await rejectionReasonLabels(workspaceId);
      return rows
        .map((row) => ({ value: row.code!, label: rejectionReasonLabel(row.code, labels) ?? row.code! }))
        .sort((a, b) => a.label.localeCompare(b.label));
    }
  }
}
