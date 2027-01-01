import "server-only";

import { and, asc, eq, gt, inArray, isNotNull, sql } from "drizzle-orm";

import {
  activityEvents,
  applications,
  candidateFiles,
  candidates,
  db,
  externalRefs,
  importItems,
  importRuns,
  type ImportItem,
  type ImportRun,
} from "@harly/db";

import { enqueueCandidateDeletionJob } from "@/features/candidates/deletion-jobs";
import type { Tx } from "@/features/candidates/lifecycle/contract";
import { actorHoldsPermission } from "@/features/workspaces/actor-access";
import { rewriteSearchText } from "@/features/search/search-text";
import { createLogger } from "@/lib/logger";
import { resumeKeyFromUrl } from "@/lib/resume/storage-key";
import { storage } from "@/lib/storage";
import { persistDomainEvent, publishPersistedDomainEvents, type PersistedDomainEvent } from "@/server/events/emit";

import { importAccess, type ImportActor } from "./access";
import { changeReason, fingerprints, type Fingerprint, type FingerprintTarget } from "./fingerprint";
import { countsOf, runItems } from "./items";
import { lockRun } from "./lease";
import type { ImportUndoPreview } from "./types";

/**
 * Undo removes what a run created and nobody has touched since. Everything
 * else stays, with the reason.
 */

const log = createLogger("imports");
const PREVIEW_BATCH = 500;
const UNDO_BATCH = 25;

export async function undoAccess(actor: ImportActor, jobId: string): Promise<boolean> {
  const access = await importAccess(actor, jobId);
  return Boolean(access && actorHoldsPermission(access, "candidates:delete"));
}

const applicationIdOf = (item: Pick<ImportItem, "decision">) =>
  (item.decision?.applicationId as string | undefined) ?? null;

const targetOf = (item: ImportItem): FingerprintTarget => ({
  candidateId: item.recordId!,
  applicationId: applicationIdOf(item),
  fileId: (item.decision?.fileId as string | undefined) ?? null,
});

function judge(item: ImportItem, now: Fingerprint) {
  const before = item.recordFingerprint as unknown as Fingerprint;
  const linked = item.action === "link";
  const reason = changeReason(before, now, linked);
  return { reason, action: reason ? ("keep" as const) : linked ? ("unlink" as const) : ("delete" as const) };
}

const committed = (run: ImportRun) => and(runItems(run), eq(importItems.status, "done"), isNotNull(importItems.recordId));

/** Says what undo would do, and remembers it: only that is carried out. */
export async function previewUndo(run: ImportRun): Promise<ImportUndoPreview> {
  const preview: ImportUndoPreview = { delete: 0, unlink: 0, keep: 0, reasons: {} };
  let after = "00000000-0000-0000-0000-000000000000";
  for (;;) {
    const items = await db
      .select()
      .from(importItems)
      .where(and(committed(run), gt(importItems.id, after)))
      .orderBy(asc(importItems.id))
      .limit(PREVIEW_BATCH);
    if (items.length === 0) return preview;
    after = items.at(-1)!.id;
    const current = await fingerprints(db, run.workspaceId, items.map(targetOf));
    const rows = items.map((item, index) => {
      const { action, reason } = judge(item, current[index]!);
      preview[action] += 1;
      if (reason) preview.reasons[reason] = (preview.reasons[reason] ?? 0) + 1;
      return { id: item.id, action, reason, fingerprint: current[index] };
    });
    await db.execute(sql`
      update "import_items" i set "undo_action" = x."action", "undo_reason_code" = x."reason", "undo_fingerprint" = x."fingerprint"
      from jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) as x("id" uuid, "action" text, "reason" text, "fingerprint" jsonb)
      where i."id" = x."id" and i."workspace_id" = ${run.workspaceId} and i."run_id" = ${run.id}
    `);
  }
}

/** One record, locked, judged again, then removed or kept. */
async function undoInTx(tx: Tx, run: ImportRun, worker: string, itemId: string, actorId: string): Promise<string[]> {
  await lockRun(tx, run.id, worker, "undoing");
  const [item] = await tx
    .select()
    .from(importItems)
    .where(and(eq(importItems.id, itemId), eq(importItems.status, "done")));
  if (!item?.recordId) return [];
  const candidateId = item.recordId;
  const applicationId = applicationIdOf(item);
  // Anything that would add a dependency now waits for this transaction.
  await tx
    .select({ id: candidates.id })
    .from(candidates)
    .where(and(eq(candidates.workspaceId, run.workspaceId), eq(candidates.id, candidateId)))
    .for("update");
  if (applicationId) {
    await tx
      .select({ id: applications.id })
      .from(applications)
      .where(and(eq(applications.workspaceId, run.workspaceId), eq(applications.id, applicationId)))
      .for("update");
  }
  const [now] = await fingerprints(tx, run.workspaceId, [targetOf(item)]);
  const judged = judge(item, now!);
  const previewed = item.undoFingerprint as unknown as Fingerprint | null;
  const reason =
    judged.reason ??
    (previewed && changeReason(previewed, now!, item.action === "link") ? "changed_since_preview" : null);
  if (reason) {
    await tx.update(importItems).set({ undoAction: "keep", undoReasonCode: reason }).where(eq(importItems.id, item.id));
    return [];
  }

  const files: string[] = [];
  const refs = (ids: string[]) =>
    tx.delete(externalRefs).where(and(eq(externalRefs.workspaceId, run.workspaceId), inArray(externalRefs.recordId, ids)));
  // The item first: erasing the candidate removes items that still point at them.
  await tx
    .update(importItems)
    .set({ status: "removed", recordId: null, candidateEmail: null, data: null, recordFingerprint: null, undoFingerprint: null, undoneAt: new Date() })
    .where(eq(importItems.id, item.id));

  if (item.action === "create") {
    await refs([candidateId, ...(applicationId ? [applicationId] : [])]);
    // The erasure worker removes the person, their files and every copy.
    await tx
      .update(candidates)
      .set({ deletedAt: new Date() })
      .where(and(eq(candidates.workspaceId, run.workspaceId), eq(candidates.id, candidateId)));
    await enqueueCandidateDeletionJob({
      workspaceId: run.workspaceId,
      candidateId,
      requestedBy: actorId,
      database: tx as unknown as typeof db,
    });
    return files;
  }

  const fileId = item.decision?.fileId as string | undefined;
  if (fileId) {
    const removed = await tx
      .delete(candidateFiles)
      .where(and(eq(candidateFiles.workspaceId, run.workspaceId), eq(candidateFiles.id, fileId)))
      .returning({ fileUrl: candidateFiles.fileUrl });
    for (const file of removed) {
      const key = resumeKeyFromUrl(file.fileUrl);
      if (key) files.push(key);
    }
    await rewriteSearchText(tx, run.workspaceId, [candidateId]);
  }
  if (applicationId) {
    await tx
      .delete(activityEvents)
      .where(
        and(
          eq(activityEvents.workspaceId, run.workspaceId),
          eq(activityEvents.entityType, "application"),
          eq(activityEvents.entityId, applicationId),
        ),
      );
    await tx
      .delete(applications)
      .where(and(eq(applications.workspaceId, run.workspaceId), eq(applications.id, applicationId)));
    await refs([applicationId]);
  }
  // The person stays; only this run's note of where they came from goes.
  await tx
    .delete(externalRefs)
    .where(and(eq(externalRefs.workspaceId, run.workspaceId), eq(externalRefs.runId, run.id), eq(externalRefs.recordId, candidateId)));
  return files;
}

export async function undoStep(input: { run: ImportRun; worker: string; deadline: number }): Promise<"more" | "done"> {
  const { run, worker, deadline } = input;
  const actorId = (run.options as { actorId?: string }).actorId ?? "";
  const jobId = (run.mapping as { jobId?: string }).jobId ?? "";
  const held = and(eq(importRuns.id, run.id), eq(importRuns.lockedBy, worker), eq(importRuns.status, "undoing"));
  if (!(await undoAccess({ workspaceId: run.workspaceId, userId: actorId }, jobId))) {
    await db
      .update(importRuns)
      .set({ status: (run.phase ?? "completed") as ImportRun["status"], phase: null, lastError: "permission_lost" })
      .where(held);
    return "done";
  }
  const items = await db
    .select({ id: importItems.id })
    .from(importItems)
    .where(and(committed(run), inArray(importItems.undoAction, ["delete", "unlink"])))
    .orderBy(asc(importItems.id))
    .limit(UNDO_BATCH);

  for (const item of items) {
    const files = await db.transaction((tx) => undoInTx(tx, run, worker, item.id, actorId));
    for (const key of files) {
      await storage.delete(key).catch((error) => log.error({ error, runId: run.id }, "imported file not deleted"));
    }
    if (Date.now() >= deadline) break;
  }
  if (items.length > 0) {
    await db.update(importRuns).set({ lockedAt: new Date() }).where(held);
    return "more";
  }

  let event: PersistedDomainEvent | undefined;
  await db.transaction(async (tx) => {
    const locked = await lockRun(tx, run.id, worker, "undoing");
    const counts = await countsOf(locked, tx);
    await tx
      .update(importRuns)
      .set({ status: "undone", phase: null, lastError: null, undoneAt: new Date() })
      .where(eq(importRuns.id, run.id));
    event = await persistDomainEvent(tx, {
      name: "import.undone",
      workspaceId: run.workspaceId,
      actorId: actorId || undefined,
      aggregateType: "import_run",
      aggregateId: run.id,
      payload: { runId: run.id, source: run.source, removed: counts.removed, kept: counts.kept },
    });
  });
  await publishPersistedDomainEvents(event ? [event] : []);
  return "done";
}
