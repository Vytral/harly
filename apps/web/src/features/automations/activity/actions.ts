"use server";

import { revalidatePath } from "next/cache";
import type { Route } from "next";
import { and, eq, inArray } from "drizzle-orm";

import { ApiError } from "@harly/api";
import { db, workflowDefinitions, workflowRuns } from "@harly/db";

import { bulkResult, type BulkResult } from "@/components/ui/bulk-result";
import { assertNotDemo } from "@/features/demo/assert-not-demo";
import { resolveSearchActor } from "@/features/search/workspace-search";
import { requirePermission } from "@/features/workspaces/permissions-server";
import { getTranslations } from "@/i18n/server";
import { logAuditEvent } from "@/lib/audit-log";
import { createLogger } from "@/lib/logger";

import { AUTOMATIONS_ENABLED } from "../status";
import { acknowledgeRuns, getRunDetail, listAttention, listRuns, type RunPageInput } from "./data";
import { bulkRetry, retryRun, retryRunWithCurrentVersion } from "./retry";
import { resolveRunSubjects } from "./subjects";
import type { RetryMode, RunDetail, RunListPage } from "./types";

const log = createLogger("automations");
const AUTOMATIONS_PATH = "/dashboard/automations";

type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };

async function actor() {
  if (!AUTOMATIONS_ENABLED) {
    const t = await getTranslations("server.automations.actions");
    throw ApiError.conflict(t("automationsDisabled"));
  }
  await requirePermission("automations:manage");
  return resolveSearchActor();
}

async function attempt<T>(work: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, ...(await work()) };
  } catch (error) {
    if (error instanceof ApiError) return { ok: false, error: error.message };
    log.error(error, "[automations] activity request failed");
    const t = await getTranslations("features.automations.activity");
    return { ok: false, error: t("requestFailed") };
  }
}

export async function listActivityAction(input: RunPageInput): Promise<Result<{ page: RunListPage }>> {
  return attempt(async () => ({ page: await listRuns(await actor(), input) }));
}

export async function listAttentionAction(input: {
  workflowId?: string;
  cursor?: string | null;
}): Promise<Result<{ page: RunListPage }>> {
  return attempt(async () => ({ page: await listAttention(await actor(), input) }));
}

export async function getRunDetailAction(runId: string): Promise<Result<{ detail: RunDetail }>> {
  return attempt(async () => ({ detail: await getRunDetail(await actor(), runId) }));
}

export async function retryWithCurrentVersionAction(runId: string): Promise<Result<{ runId: string }>> {
  return attempt(async () => {
    const who = await actor();
    const run = await retryRunWithCurrentVersion(who, { runId });
    await logAuditEvent({
      workspaceId: who.workspaceId,
      actorId: who.userId,
      action: "automation.run.retried_current_version",
      resourceType: "workflow_run",
      resourceId: runId,
      metadata: { retryRunId: run.id },
    });
    revalidatePath(AUTOMATIONS_PATH);
    return { runId: run.id };
  });
}

export async function retrySameVersionAction(runId: string): Promise<Result<{ runId: string }>> {
  return attempt(async () => {
    const who = await actor();
    await retryRun(who, { runId });
    await logAuditEvent({
      workspaceId: who.workspaceId,
      actorId: who.userId,
      action: "automation.run.retry_requested",
      resourceType: "workflow_run",
      resourceId: runId,
    });
    revalidatePath(AUTOMATIONS_PATH);
    return { runId };
  });
}

export async function acknowledgeRunsAction(runIds: string[]): Promise<Result<{ count: number }>> {
  return attempt(async () => {
    const who = await actor();
    const marked = await acknowledgeRuns(who, runIds);
    if (marked.length > 0) {
      await logAuditEvent({
        workspaceId: who.workspaceId,
        actorId: who.userId,
        action: "automation.runs.acknowledged",
        resourceType: "workflow_run",
        resourceId: marked.length === 1 ? marked[0] : undefined,
        metadata: { runIds: marked },
      });
      revalidatePath(AUTOMATIONS_PATH);
    }
    return { count: marked.length };
  });
}

export async function bulkRetryAction(input: {
  runIds: string[];
  mode: RetryMode;
}): Promise<Result<{ result: BulkResult }>> {
  return attempt(async () => {
    assertNotDemo();
    const who = await actor();
    const items = await bulkRetry(who, input);
    const rows = await db
      .select({
        id: workflowRuns.id,
        candidateId: workflowRuns.candidateId,
        applicationId: workflowRuns.applicationId,
        triggerEvent: workflowRuns.triggerEvent,
        triggerPayload: workflowRuns.triggerPayload,
        name: workflowDefinitions.name,
      })
      .from(workflowRuns)
      .innerJoin(workflowDefinitions, eq(workflowDefinitions.id, workflowRuns.workflowId))
      .where(
        and(
          eq(workflowRuns.workspaceId, who.workspaceId),
          inArray(workflowRuns.id, items.map((item) => item.runId)),
        ),
      );
    const subjects = await resolveRunSubjects(who, rows);
    const names = new Map(rows.map((row) => [row.id, row.name]));
    const result = bulkResult(
      items.map((item) => {
        const subject = subjects.get(item.runId)?.subject;
        // A run the viewer may not see, or another workspace's, is not named.
        const name = subject?.kind === "restricted" ? undefined : names.get(item.runId);
        const person = subject?.kind === "record" ? subject.candidate?.name : undefined;
        return {
          id: item.runId,
          label: name ? [name, person].filter(Boolean).join(" · ") : "",
          status: item.status,
          reason: item.reason,
          href: name ? (`${AUTOMATIONS_PATH}/runs/${item.newRunId ?? item.runId}` as Route) : undefined,
        };
      }),
    );
    await logAuditEvent({
      workspaceId: who.workspaceId,
      actorId: who.userId,
      action: "automation.runs.bulk_retry",
      resourceType: "workflow_run",
      metadata: {
        mode: input.mode,
        ...result.counts,
        requested: result.requested,
        retriedRunIds: items.filter((item) => item.status === "done").map((item) => item.runId),
      },
    });
    revalidatePath(AUTOMATIONS_PATH);
    return { result };
  });
}
