import "server-only";

import { createHash } from "node:crypto";

import { and, asc, eq, isNotNull, isNull, sql } from "drizzle-orm";

import {
  activityEvents,
  applications,
  candidateDeletionJobs,
  candidates,
  db,
  externalRefs,
  importItems,
  type ImportRun,
} from "@harly/db";

import {
  createApplicationInTx,
  getApplicationConflictCode,
  type ApplicationCreatedEffects,
} from "@/features/applications/create-application";
import type { Tx } from "@/features/candidates/lifecycle/contract";
import { createLogger } from "@/lib/logger";

import { fingerprints } from "./fingerprint";
import { LeaseLost, lockRun } from "./lease";
import { importRowSchema, type ImportValues } from "./rows";
import { RESUME_SOURCES, type ImportSourceKey } from "./types";

const log = createLogger("imports");

/** The job stopped taking applications: the whole run waits. */
export class RunBlocked extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

/** Rolls back the row, then records why. */
class RowRefused extends Error {
  constructor(
    readonly status: "skipped" | "failed",
    readonly code: string,
  ) {
    super(code);
  }
}

export type ItemData = { values: Record<string, string>; personId: string };

async function findRef(tx: Tx, run: ImportRun, entity: "candidate" | "application", externalId: string) {
  const [ref] = await tx
    .select()
    .from(externalRefs)
    .where(
      and(
        eq(externalRefs.workspaceId, run.workspaceId),
        eq(externalRefs.source, run.source),
        eq(externalRefs.entity, entity),
        eq(externalRefs.externalId, externalId),
      ),
    );
  return ref ?? null;
}

async function deleteRef(tx: Tx, run: ImportRun, entity: "candidate" | "application", externalId: string) {
  await tx
    .delete(externalRefs)
    .where(
      and(
        eq(externalRefs.workspaceId, run.workspaceId),
        eq(externalRefs.source, run.source),
        eq(externalRefs.entity, entity),
        eq(externalRefs.externalId, externalId),
      ),
    );
}

const personColumns = {
  id: candidates.id,
  deletedAt: candidates.deletedAt,
  anonymizedAt: candidates.anonymizedAt,
  mergedIntoId: candidates.mergedIntoId,
};

/** By source reference first, then by email. */
async function matchPerson(tx: Tx, run: ImportRun, personId: string, email: string) {
  const byId = async (id: string) =>
    (
      await tx
        .select(personColumns)
        .from(candidates)
        .where(and(eq(candidates.workspaceId, run.workspaceId), eq(candidates.id, id)))
        .for("key share")
    )[0];
  const ref = await findRef(tx, run, "candidate", personId);
  if (ref) {
    let person = await byId(ref.recordId);
    for (let hops = 0; person?.mergedIntoId && hops < 5; hops += 1) person = await byId(person.mergedIntoId);
    if (person) return person;
    await deleteRef(tx, run, "candidate", personId);
  }
  // A live profile wins over a trashed one. Asked apart so that each uses its index.
  for (const trashed of [isNull(candidates.deletedAt), isNotNull(candidates.deletedAt)]) {
    const [person] = await tx
      .select(personColumns)
      .from(candidates)
      .where(and(eq(candidates.workspaceId, run.workspaceId), trashed, sql`lower(${candidates.email}) = ${email}`))
      .orderBy(asc(candidates.createdAt))
      .limit(1)
      .for("key share");
    if (person) return person;
  }
  return null;
}

async function commitInTx(
  tx: Tx,
  input: { runId: string; worker: string; itemId: string; jobId: string; actorId: string },
): Promise<ApplicationCreatedEffects | null> {
  const run = await lockRun(tx, input.runId, input.worker, "committing");
  const [item] = await tx
    .select()
    .from(importItems)
    .where(and(eq(importItems.id, input.itemId), eq(importItems.status, "pending")));
  if (!item) return null;
  const data = item.data as ItemData | null;
  const parsed = importRowSchema.safeParse(data?.values);
  if (!data || !parsed.success) throw new RowRefused("failed", parsed.error?.issues[0]?.message ?? "invalidRow");
  const values: ImportValues = parsed.data;
  // CSV rows have no id at the source: the address names the person.
  const personId = data.personId || sha256(values.email);
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`import:${run.workspaceId}:${run.source}:${personId}`}, 0))`,
  );

  const match = await matchPerson(tx, run, personId, values.email);
  // Nothing is ever written to an anonymized or trashed profile.
  if (match?.anonymizedAt) throw new RowRefused("skipped", "anonymized");
  if (match?.deletedAt) throw new RowRefused("skipped", "candidateInTrash");
  if (match) {
    const [erasure] = await tx
      .select({ id: candidateDeletionJobs.id })
      .from(candidateDeletionJobs)
      .where(and(eq(candidateDeletionJobs.workspaceId, run.workspaceId), eq(candidateDeletionJobs.candidateId, match.id)));
    if (erasure) throw new RowRefused("skipped", "candidateInTrash");
  }

  const applicationKey = `${item.externalId.startsWith("row:") ? personId : item.externalId}:${input.jobId}`;
  const imported = await findRef(tx, run, "application", applicationKey);
  if (imported) {
    const [existing] = await tx
      .select({ id: applications.id })
      .from(applications)
      .where(and(eq(applications.workspaceId, run.workspaceId), eq(applications.id, imported.recordId)));
    // Imported before, whatever has happened to it since.
    if (existing) throw new RowRefused("skipped", "already_in_pipeline");
    await deleteRef(tx, run, "application", applicationKey);
  }

  const candidateId =
    match?.id ??
    (
      await tx
        .insert(candidates)
        .values({ workspaceId: run.workspaceId, ...values })
        .returning({ id: candidates.id })
    )[0]!.id;

  const created = await createApplicationInTx(tx, {
    workspaceId: run.workspaceId,
    jobId: input.jobId,
    channel: "csv_import",
    candidate: { kind: "existing", candidateId },
    actorUserId: input.actorId,
    silent: !run.triggerAutomations,
  });
  if (!created.ok) {
    if (created.code === "alreadyApplied") throw new RowRefused("skipped", "already_in_pipeline");
    if (created.code === "jobNotOpen" || created.code === "jobNotFound") throw new RunBlocked("job_not_open");
    throw new RowRefused("failed", created.code === "notAccepting" ? "noOpenPipelineStage" : "importRowFailed");
  }

  const ref = { workspaceId: run.workspaceId, source: run.source, runId: run.id };
  await tx
    .insert(externalRefs)
    .values([
      { ...ref, entity: "candidate", externalId: personId, recordType: "candidate", recordId: candidateId },
      { ...ref, entity: "application", externalId: applicationKey, recordType: "application", recordId: created.application.id },
    ])
    .onConflictDoNothing();

  // The record says where it came from, not only that it was a file.
  await tx.insert(activityEvents).values({
    workspaceId: run.workspaceId,
    actorId: input.actorId,
    entityType: "application",
    entityId: created.application.id,
    type: "application.imported",
    metadata: { source: run.source, channel: "csv_import", jobId: input.jobId, runId: run.id },
  });

  const [fingerprint] = await fingerprints(tx, run.workspaceId, [{ candidateId, applicationId: created.application.id }]);
  const wantsFile =
    (run.options as { includeResumes?: boolean }).includeResumes && RESUME_SOURCES.includes(run.source as ImportSourceKey);
  const updated = await tx
    .update(importItems)
    .set({
      status: "done",
      action: match ? "link" : "create",
      recordId: candidateId,
      recordFingerprint: fingerprint as unknown as Record<string, unknown>,
      decision: { ...item.decision, applicationId: created.application.id, ...(wantsFile ? { file: "pending" } : {}) },
      // Personal data is not kept once the record exists.
      data: null,
      candidateEmail: null,
      errorCode: null,
    })
    .where(and(eq(importItems.id, item.id), eq(importItems.status, "pending")))
    .returning({ id: importItems.id });
  // Erased while this transaction was under way: nothing of it may stay.
  if (updated.length === 0) throw new LeaseLost();
  return run.triggerAutomations ? created.effects : null;
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

const RETRYABLE = new Set(["23505", "40001", "40P01"]);

function databaseCode(error: unknown): string {
  for (let current = error; typeof current === "object" && current; current = (current as { cause?: unknown }).cause) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string") return code;
  }
  return "";
}

/** One person, one short transaction: a bad row never rolls back the rest. */
export async function commitItem(input: {
  runId: string;
  worker: string;
  itemId: string;
  jobId: string;
  actorId: string;
}): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    let effects: ApplicationCreatedEffects | null;
    try {
      effects = await db.transaction((tx) => commitInTx(tx, input));
    } catch (error) {
      if (error instanceof LeaseLost || error instanceof RunBlocked) throw error;
      if (attempt === 0 && (RETRYABLE.has(databaseCode(error)) || getApplicationConflictCode(error))) continue;
      if (!(error instanceof RowRefused)) {
        // The error may quote the row, so only its class of failure is logged.
        log.error({ runId: input.runId, code: databaseCode(error) }, "import row failed");
      }
      const refusal = error instanceof RowRefused ? error : new RowRefused("failed", "importRowFailed");
      await db
        .update(importItems)
        .set({ status: refusal.status, action: "skip", errorCode: refusal.code })
        .where(and(eq(importItems.id, input.itemId), eq(importItems.status, "pending")));
      return;
    }
    try {
      await effects?.run();
    } catch (error) {
      log.error({ error, runId: input.runId }, "import follow-up delivery failed");
    }
    return;
  }
}
