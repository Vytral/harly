"use server";

import type { Route } from "next";
import { after } from "next/server";
import { and, asc, eq } from "drizzle-orm";

import { db, emailTemplates, member, user } from "@harly/db";

import type { BulkResult } from "@/components/ui/bulk-result";
import { usableInBulkEmail } from "@/features/mailbox/inbox-templates";
import { resolveSearchActor } from "@/features/search/workspace-search";
import { getRolePolicy } from "@/features/workspaces/permissions-server";
import { getTranslations } from "@/i18n/server";

import { mayRun } from "./actor";
import {
  cancelBulk,
  moveStages,
  getBulk,
  getBulkRows,
  listBulk,
  previewBulk,
  retryBulk,
  startBulk,
  undoBulk,
} from "./service";
import type { BulkOperationView, BulkOutcome, BulkPreview } from "./types";
import { runBulkTick } from "./worker";

/** Start now instead of at the scheduler's next round. The cron finishes it. */
function kick(operationId: string) {
  after(async () => {
    await runBulkTick({ operationId });
  });
}

export async function previewBulkAction(input: {
  params: unknown;
  selection: unknown;
}): Promise<BulkOutcome<BulkPreview>> {
  return previewBulk(await resolveSearchActor(), input);
}

export async function startBulkAction(input: {
  params: unknown;
  ids: string[];
  versions: number[];
  idempotencyKey: string;
}): Promise<BulkOutcome<{ operationId: string }>> {
  const result = await startBulk(await resolveSearchActor(), input);
  if (result.ok) kick(result.value.operationId);
  return result;
}

export async function listBulkAction(): Promise<BulkOperationView[]> {
  return listBulk(await resolveSearchActor());
}

export async function getBulkAction(id: string): Promise<BulkOperationView | null> {
  return getBulk(await resolveSearchActor(), id);
}

export async function getBulkResultAction(
  id: string,
): Promise<{ view: BulkOperationView; result: BulkResult } | null> {
  const actor = await resolveSearchActor();
  const view = await getBulk(actor, id);
  if (!view) return null;
  const t = await getTranslations("features.bulk.reason");
  const rows = await getBulkRows(actor, id);
  return {
    view,
    result: {
      requested: view.total,
      counts: { done: view.done, skipped: view.skipped, failed: view.failed },
      items: rows.map((row) => ({
        id: row.id,
        label: row.name,
        status: row.status,
        ...(row.reason ? { reason: t(row.reason) } : {}),
        ...(row.name && row.candidateId
          ? { href: `/dashboard/candidates/${row.candidateId}` as Route }
          : {}),
      })),
    },
  };
}

export async function cancelBulkAction(id: string): Promise<boolean> {
  return cancelBulk(await resolveSearchActor(), id);
}

export async function retryBulkAction(id: string): Promise<boolean> {
  const retried = await retryBulk(await resolveSearchActor(), id);
  if (retried) kick(id);
  return retried;
}

export async function undoBulkAction(id: string): Promise<BulkOutcome<{ operationId: string }>> {
  const result = await undoBulk(await resolveSearchActor(), id);
  if (result.ok) kick(result.value.operationId);
  return result;
}

export type BulkOptions = {
  /** People who may be given ownership; each application is checked again. */
  owners: { userId: string; name: string }[];
  templates: { id: string; name: string; subject: string; body: string }[];
  /** Move only; empty when the selection is not all in one job. */
  stages: { id: string; name: string }[];
};

export async function getBulkOptionsAction(
  action: "owner" | "email" | "move",
  selection?: unknown,
): Promise<BulkOptions> {
  const actor = await resolveSearchActor();
  const none: BulkOptions = { owners: [], templates: [], stages: [] };
  if (!mayRun(actor, action)) return none;
  if (action === "move") return { ...none, stages: await moveStages(actor, selection) };
  if (action === "email") {
    const rows = await db
      .select({
        id: emailTemplates.id,
        name: emailTemplates.name,
        type: emailTemplates.type,
        subject: emailTemplates.subject,
        body: emailTemplates.body,
      })
      .from(emailTemplates)
      .where(eq(emailTemplates.workspaceId, actor.workspaceId))
      .orderBy(asc(emailTemplates.name));
    return { ...none, templates: rows.filter((row) => usableInBulkEmail(row)) };
  }
  const members = await db
    .select({ userId: member.userId, role: member.role, name: user.name })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(and(eq(member.organizationId, actor.workspaceId), eq(member.status, "active")))
    .orderBy(asc(user.name));
  const viewers = await Promise.all(
    members.map(async (row) =>
      (await getRolePolicy(actor.workspaceId, row.role)).permissions.includes("candidates:view"),
    ),
  );
  return {
    ...none,
    owners: members.flatMap((row, index) =>
      viewers[index] ? [{ userId: row.userId, name: row.name }] : [],
    ),
  };
}
