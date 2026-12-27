import { listedSection, version } from "./access-section";
import "server-only";

import { and, asc, eq, inArray, sql } from "drizzle-orm";

import { db, externalRefs } from "@harly/db";

import {
  excluded,
  excludedFromAll,
  handled,
  type CandidateLifecycle,
  type RemovalContext,
} from "./contract";

const list = (values: readonly string[]) =>
  values.length > 0 ? sql.join(values.map((value) => sql`${value}`), sql`, `) : sql`null`;

/**
 * Staged rows (by the record they made, their address, or a matched parent row
 * of the same run) and the source ids of the records.
 */
async function forget({ tx, workspaceId, addresses }: RemovalContext, recordIds: string[]) {
  await tx.execute(sql`
    with recursive about as (
      select "id", "run_id", "external_id" from "import_items"
      where "workspace_id" = ${workspaceId}
        and ("record_id"::text in (${list(recordIds)}) or lower("candidate_email") in (${list(addresses)}))
      union
      select child."id", child."run_id", child."external_id" from "import_items" child
      inner join about on child."run_id" = about."run_id"
        and child."parent_external_id" = about."external_id"
      where child."workspace_id" = ${workspaceId}
    )
    delete from "import_items" where "id" in (select "id" from about)
  `);
  await tx
    .delete(externalRefs)
    .where(and(eq(externalRefs.workspaceId, workspaceId), inArray(externalRefs.recordId, recordIds)));
}

/** Imports from other systems (design 07). */
export const importsLifecycle: CandidateLifecycle = {
  domain: "imports",
  tables: {
    import_items: {
      merge: excluded("keeps naming what the run created, so that undo can tell what changed"),
      anonymize: handled,
      erase: handled,
      export: excluded("temporary staging copy, cleared after the run"),
      accessExport: excluded("temporary staging copy, cleared after the run"),
    },
    import_runs: excludedFromAll("run settings and counts, no candidate data"),
    external_refs: {
      merge: handled,
      anonymize: handled,
      erase: handled,
      export: handled,
      accessExport: handled,
    },
  },
  async merge({ tx, workspaceId, survivorId, duplicateId }) {
    await tx
      .update(externalRefs)
      .set({ recordId: survivorId })
      .where(and(eq(externalRefs.workspaceId, workspaceId), eq(externalRefs.recordId, duplicateId)));
  },
  async anonymize(context) {
    await forget(context, context.relatedIds.concat(context.candidateId));
  },
  async erase(context) {
    await forget(context, context.relatedIds.concat(context.mergedIds));
  },
  async export({ workspaceId, candidateId, applicationIds }) {
    return {
      importedFrom: await db
        .select({
          source: externalRefs.source,
          entity: externalRefs.entity,
          externalId: externalRefs.externalId,
          importedAt: externalRefs.createdAt,
        })
        .from(externalRefs)
        .where(
          and(
            eq(externalRefs.workspaceId, workspaceId),
            inArray(externalRefs.recordId, [candidateId, ...applicationIds]),
          ),
        )
        .orderBy(asc(externalRefs.source), asc(externalRefs.entity), asc(externalRefs.externalId)),
    };
  },
  accessExport(context) {
    const { workspaceId, candidateId, applicationIds, mergedIds } = context;
    return [
      listedSection(context, "importedFrom", ["external_refs"], async () => {
        const rows = await db
          .select({
            source: externalRefs.source,
            entity: externalRefs.entity,
            externalId: externalRefs.externalId,
            recordId: externalRefs.recordId,
            createdAt: externalRefs.createdAt,
          })
          .from(externalRefs)
          .where(
            and(
              eq(externalRefs.workspaceId, workspaceId),
              inArray(externalRefs.recordId, [candidateId, ...mergedIds, ...applicationIds]),
            ),
          )
          .orderBy(asc(externalRefs.source), asc(externalRefs.entity), asc(externalRefs.externalId));
        return rows.map((row) => ({
          id: `${row.source}:${row.entity}:${row.externalId}`,
          version: version(row.createdAt),
          fields: row,
        }));
      }),
    ];
  },
};
