import { columnsExcept, tableSection } from "./access-section";
import "server-only";

import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";

import {
  applicationDrafts,
  candidateLinks,
  candidateRequests,
  candidateSurveyInvites,
  db,
  jobAlertSubscriptions,
  jobs,
  talentConsents,
} from "@harly/db";

import {
  cascade,
  excluded,
  excludedFromAll,
  handled,
  type CandidateLifecycle,
  type Executor,
  type MergeContext,
  type RemovalContext,
} from "./contract";
import { keep } from "./values";

const FOLLOWS = excluded("has no candidate column: it moves with its application");
const BY_ADDRESS = excluded(
  "keyed by the address that opted in; merging records moves no address",
);

const byAddress = (
  table: typeof applicationDrafts | typeof jobAlertSubscriptions,
  workspaceId: string,
  addresses: readonly string[],
) => and(eq(table.workspaceId, workspaceId), inArray(sql`lower(${table.email})`, [...addresses]));

async function draftKeys(executor: Executor, workspaceId: string, addresses: readonly string[]) {
  if (addresses.length === 0) return [];
  const rows = await executor
    .select({ key: applicationDrafts.resumeKey })
    .from(applicationDrafts)
    .where(byAddress(applicationDrafts, workspaceId, addresses));
  return rows
    .map((row) => row.key)
    .filter((key): key is string => Boolean(key?.startsWith(`workspaces/${workspaceId}/`)));
}

/** Drafts, job alerts and the links that name one of them instead of a candidate. */
async function deleteByAddress({ tx, workspaceId, addresses }: RemovalContext) {
  if (addresses.length === 0) return;
  const drafts = await tx
    .delete(applicationDrafts)
    .where(byAddress(applicationDrafts, workspaceId, addresses))
    .returning({ id: applicationDrafts.id });
  const alerts = await tx
    .delete(jobAlertSubscriptions)
    .where(byAddress(jobAlertSubscriptions, workspaceId, addresses))
    .returning({ id: jobAlertSubscriptions.id });
  const ids = [...drafts, ...alerts].map((row) => row.id);
  if (ids.length > 0) {
    await tx
      .delete(candidateLinks)
      .where(
        and(eq(candidateLinks.workspaceId, workspaceId), sql`${candidateLinks.data}::text ~ ${ids.join("|")}`),
      );
  }
}

const linksOf = (workspaceId: string, candidateIds: string[], applicationIds: string[]) =>
  and(
    eq(candidateLinks.workspaceId, workspaceId),
    or(
      inArray(candidateLinks.candidateId, candidateIds),
      applicationIds.length > 0 ? inArray(candidateLinks.applicationId, applicationIds) : undefined,
    ),
  );

/**
 * A talent consent is a person's own act. Merging says both records are one
 * person, so grants move to the survivor exactly as given (text, version,
 * language, source, date and consent record) and the audit entry names which
 * came from the duplicate. A merge never lengthens or revives a consent: a
 * withdrawal on either record ends an earlier grant on the other, and when both
 * are live the survivor's stays and the duplicate's is superseded.
 */
async function mergeTalentConsents({ tx, workspaceId, survivorId, duplicateId, now, audit }: MergeContext) {
  const rows = await tx
    .select()
    .from(talentConsents)
    .where(
      and(
        eq(talentConsents.workspaceId, workspaceId),
        inArray(talentConsents.candidateId, [survivorId, duplicateId]),
      ),
    )
    .for("update");
  const moved = rows.filter((row) => row.candidateId === duplicateId);
  if (moved.length === 0) return;
  const kept = rows.filter((row) => row.candidateId === survivorId);
  const live = (list: typeof rows) => list.find((row) => !row.withdrawnAt && !row.supersededAt);
  const withdrawalAfter = (list: typeof rows, grantedAt: Date) =>
    list.map((row) => row.withdrawnAt).find((at): at is Date => !!at && at >= grantedAt);

  const change = (id: string, values: { withdrawnAt: Date } | { supersededAt: Date }) =>
    tx.update(talentConsents).set(values).where(eq(talentConsents.id, id));
  const keptLive = live(kept);
  const movedLive = live(moved);
  const endsKept = keptLive && withdrawalAfter(moved, keptLive.grantedAt);
  const endsMoved = movedLive && withdrawalAfter(kept, movedLive.grantedAt);
  if (keptLive && endsKept) await change(keptLive.id, { withdrawnAt: endsKept });
  if (movedLive && endsMoved) await change(movedLive.id, { withdrawnAt: endsMoved });
  if (keptLive && !endsKept && movedLive && !endsMoved) {
    await change(movedLive.id, { supersededAt: now });
  }
  await tx
    .update(talentConsents)
    .set({ candidateId: survivorId })
    .where(and(eq(talentConsents.workspaceId, workspaceId), eq(talentConsents.candidateId, duplicateId)));
  audit.talentConsentsFromDuplicate = moved.map((row) => row.id);
}

/** What candidates do for themselves (design 04). */
export const selfServiceLifecycle: CandidateLifecycle = {
  domain: "self-service",
  tables: {
    candidate_links: {
      merge: handled,
      anonymize: handled,
      erase: cascade("candidate_links_candidate_id_candidates_id_fk"),
      export: excluded("single-use secrets"),
      accessExport: excluded("secrets: single-use links"),
    },
    application_drafts: {
      merge: BY_ADDRESS,
      anonymize: handled,
      erase: handled,
      export: handled,
      accessExport: handled,
    },
    job_alert_subscriptions: {
      merge: BY_ADDRESS,
      anonymize: handled,
      erase: handled,
      export: handled,
      accessExport: handled,
    },
    candidate_requests: {
      merge: FOLLOWS,
      anonymize: handled,
      erase: cascade("candidate_requests_application_id_applications_id_fk"),
      export: handled,
      accessExport: handled,
    },
    candidate_survey_invites: {
      merge: FOLLOWS,
      anonymize: handled,
      erase: cascade("candidate_survey_invites_application_id_applications_id_fk"),
      export: excluded("send schedule; its presence would reveal a held rejection"),
      accessExport: excluded("work queue: the schedule for sending a survey"),
    },
    candidate_survey_responses: excludedFromAll("anonymous by design: nothing links a row to a person"),
    talent_consents: {
      merge: handled,
      anonymize: handled,
      erase: cascade("talent_consents_candidate_id_candidates_id_fk"),
      export: handled,
      accessExport: handled,
    },
  },
  storageKeys: {
    anonymize: ({ executor, workspaceId, addresses }) => draftKeys(executor, workspaceId, addresses),
    async erase({ executor, workspaceId, addresses }) {
      return { keys: await draftKeys(executor, workspaceId, addresses) };
    },
  },
  async merge(context) {
    const { tx, workspaceId, survivorId, duplicateId, survivorApplicationIds, duplicateApplicationIds, now } = context;
    // Every link already sent to either record stops working.
    const both = linksOf(
      workspaceId,
      [survivorId, duplicateId],
      [...survivorApplicationIds, ...duplicateApplicationIds],
    );
    await tx
      .update(candidateLinks)
      .set({ revokedAt: now })
      .where(and(both, isNull(candidateLinks.revokedAt), isNull(candidateLinks.usedAt)));
    await tx
      .update(candidateLinks)
      .set({ candidateId: survivorId })
      .where(and(eq(candidateLinks.workspaceId, workspaceId), eq(candidateLinks.candidateId, duplicateId)));
    await mergeTalentConsents(context);
  },
  async anonymize(context) {
    const { tx, workspaceId, candidateId, applicationIds } = context;
    await tx.delete(candidateLinks).where(linksOf(workspaceId, [candidateId], applicationIds));
    await tx
      .delete(talentConsents)
      .where(and(eq(talentConsents.workspaceId, workspaceId), eq(talentConsents.candidateId, candidateId)));
    if (applicationIds.length > 0) {
      await tx
        .update(candidateRequests)
        .set({
          payload: sql`${candidateRequests.payload} - 'note' - 'typedName'`,
          answerNote: null,
          updatedAt: keep(candidateRequests.updatedAt),
        })
        .where(
          and(
            eq(candidateRequests.workspaceId, workspaceId),
            inArray(candidateRequests.applicationId, applicationIds),
          ),
        );
      await tx
        .delete(candidateSurveyInvites)
        .where(
          and(
            eq(candidateSurveyInvites.workspaceId, workspaceId),
            inArray(candidateSurveyInvites.applicationId, applicationIds),
          ),
        );
    }
    await deleteByAddress(context);
  },
  async erase(context) {
    const { tx, workspaceId, candidateId, applicationIds } = context;
    await tx.delete(candidateLinks).where(linksOf(workspaceId, [candidateId], applicationIds));
    await deleteByAddress(context);
  },
  async export({ workspaceId, candidateId, addresses, applicationIds, heldApplicationIds }) {
    const [requests, consents, alerts, drafts] = await Promise.all([
      applicationIds.length === 0
        ? []
        : db
            .select({
              applicationId: candidateRequests.applicationId,
              kind: candidateRequests.kind,
              status: candidateRequests.status,
              request: candidateRequests.payload,
              answerNote: candidateRequests.answerNote,
              createdAt: candidateRequests.createdAt,
              decidedAt: candidateRequests.decidedAt,
            })
            .from(candidateRequests)
            .where(
              and(
                eq(candidateRequests.workspaceId, workspaceId),
                inArray(candidateRequests.applicationId, applicationIds),
              ),
            )
            .orderBy(asc(candidateRequests.createdAt), asc(candidateRequests.id)),
      db
        .select({
          purpose: talentConsents.purpose,
          textVersion: talentConsents.textVersion,
          locale: talentConsents.locale,
          source: talentConsents.source,
          grantedAt: talentConsents.grantedAt,
          expiresAt: talentConsents.expiresAt,
          withdrawnAt: talentConsents.withdrawnAt,
          supersededAt: talentConsents.supersededAt,
        })
        .from(talentConsents)
        .where(and(eq(talentConsents.workspaceId, workspaceId), eq(talentConsents.candidateId, candidateId)))
        .orderBy(asc(talentConsents.grantedAt), asc(talentConsents.id)),
      addresses.length === 0
        ? []
        : db
            .select({
              filters: jobAlertSubscriptions.filters,
              locale: jobAlertSubscriptions.locale,
              createdAt: jobAlertSubscriptions.createdAt,
              confirmedAt: jobAlertSubscriptions.confirmedAt,
              lastSentAt: jobAlertSubscriptions.lastSentAt,
            })
            .from(jobAlertSubscriptions)
            .where(byAddress(jobAlertSubscriptions, workspaceId, addresses)),
      addresses.length === 0
        ? []
        : db
            .select({
              jobTitle: jobs.title,
              data: applicationDrafts.data,
              updatedAt: applicationDrafts.updatedAt,
              expiresAt: applicationDrafts.expiresAt,
            })
            .from(applicationDrafts)
            .innerJoin(jobs, eq(jobs.id, applicationDrafts.jobId))
            .where(byAddress(applicationDrafts, workspaceId, addresses))
            .orderBy(asc(applicationDrafts.updatedAt)),
    ]);
    return {
      candidateRequests: requests.map((row) =>
        // A held rejection may already have closed the request.
        heldApplicationIds.has(row.applicationId)
          ? { ...row, status: "open", answerNote: null, decidedAt: null }
          : row,
      ),
      talentConsents: consents,
      jobAlerts: alerts,
      applicationDrafts: drafts,
    };
  },
  accessExport(context) {
    const { workspaceId, candidateId, addresses, applicationIds } = context;
    return [
      tableSection(context, "candidateRequests", {
        table: candidateRequests,
        where: and(eq(candidateRequests.workspaceId, workspaceId), inArray(candidateRequests.applicationId, applicationIds)),
      }),
      tableSection(context, "talentConsents", {
        table: talentConsents,
        where: and(eq(talentConsents.workspaceId, workspaceId), eq(talentConsents.candidateId, candidateId)),
      }),
      tableSection(context, "jobAlerts", {
        table: jobAlertSubscriptions,
        where: byAddress(jobAlertSubscriptions, workspaceId, addresses),
        columns: columnsExcept(jobAlertSubscriptions, "emailHash"),
      }),
      tableSection(context, "applicationDrafts", {
        table: applicationDrafts,
        where: byAddress(applicationDrafts, workspaceId, addresses),
        columns: columnsExcept(applicationDrafts, "resumeKey", "emailHash"),
        async files() {
          if (addresses.length === 0) return [];
          const rows = await db
            .select({ id: applicationDrafts.id, key: applicationDrafts.resumeKey })
            .from(applicationDrafts)
            .where(byAddress(applicationDrafts, workspaceId, addresses));
          return rows.flatMap((row) =>
            row.key?.startsWith(`workspaces/${workspaceId}/`)
              ? [{ entryId: row.id, storageKey: row.key, name: `draft-resume.${row.key.split(".").pop()}`, size: null }]
              : [],
          );
        },
      }),
    ];
  },
};
