"use server";

import { z } from "zod";
import { and, eq } from "drizzle-orm";

import { applications, candidates, db, jobs } from "@harly/db";

import { localizePortalNotification } from "@/features/portal/notification-copy";
import { actorHasPermission, jobScopeSql } from "@/features/search/scope";
import { resolveSearchActor } from "@/features/search/workspace-search";
import { requireCandidatePermission } from "@/features/workspaces/permissions-server";
import { getLocale, getTranslations } from "@/i18n/server";

import { heldRejectionNotice, listCandidateCommunications } from "./log";
import { communicationLogCoverage } from "./log-backfill";
import type { Communication } from "./log-shared";

const PAGE = 20;

const input = z.object({
  candidateId: z.uuid(),
  applicationId: z.uuid().nullish(),
  cursor: z.object({ createdAt: z.iso.datetime(), id: z.uuid() }).nullish(),
});

export type CommunicationPage = {
  items: Communication[];
  nextCursor: { createdAt: string; id: string } | null;
  /** When a held rejection will reach the candidate. */
  heldUntil: string | null;
  /** Older email may be missing: still being linked, or queued before linking began. */
  coverage: { linking: boolean; completeSince: string | null };
  mayOpenDeliveryLog: boolean;
  /** For the actions on a row, which check the permission again. */
  workspaceId: string;
};

export async function listCandidateCommunicationsAction(
  values: z.input<typeof input>,
): Promise<CommunicationPage> {
  const { candidateId, applicationId, cursor } = input.parse(values);
  const context = await requireCandidatePermission("candidates:view", candidateId);
  const actor = await resolveSearchActor();
  const rows = await listCandidateCommunications(actor, candidateId, { applicationId, cursor, limit: PAGE });
  if (!rows) throw new Error("Candidate not found.");
  const items = rows.slice(0, PAGE);
  const last = items.at(-1);

  const workspaceId = context.organization.id;
  const [locale, t, [candidate], visible, coverage] = await Promise.all([
    getLocale(),
    getTranslations("labels.portalNotifications"),
    db
      .select({ createdAt: candidates.createdAt })
      .from(candidates)
      .where(and(eq(candidates.id, candidateId), eq(candidates.workspaceId, workspaceId))),
    db
      .select({ id: applications.id })
      .from(applications)
      .innerJoin(jobs, eq(jobs.id, applications.jobId))
      // A rejection from a job this person cannot open is not theirs to know.
      .where(
        and(
          eq(applications.workspaceId, workspaceId),
          eq(applications.candidateId, candidateId),
          jobScopeSql(actor),
        ),
      ),
    communicationLogCoverage(),
  ]);
  const held = await heldRejectionNotice(workspaceId, visible.map((row) => row.id));
  const predates = !coverage.since || (candidate ? candidate.createdAt < coverage.since : false);

  return {
    items: items.map((item) =>
      item.notice
        ? {
            ...item,
            notice: {
              ...item.notice,
              // Without params (an offer this person may not read) the notice stays unnamed.
              title: item.notice.params
                ? localizePortalNotification({ ...item.notice, body: null }, t as never, locale).title
                : "",
              params: null,
            },
          }
        : item,
    ),
    nextCursor: rows.length > PAGE && last ? { createdAt: last.at, id: last.id } : null,
    heldUntil: held?.toISOString() ?? null,
    coverage: {
      linking: coverage.linking && predates,
      completeSince: predates ? (coverage.since?.toISOString() ?? null) : null,
    },
    mayOpenDeliveryLog: actorHasPermission(actor, "settings:edit"),
    workspaceId,
  };
}
