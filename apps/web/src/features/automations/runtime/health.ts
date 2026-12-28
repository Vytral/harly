import "server-only";

import { createHash } from "node:crypto";

import { and, desc, eq, gt, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";

import {
  db,
  notifications,
  workflowApprovalVotes,
  workflowDefinitions,
  workflowDefinitionVersions,
  workflowNodeExecutions,
  workflowRuns,
} from "@harly/db";
import { isDemoMode } from "@harly/config";

import { activeMembers } from "@/features/comms/audience";
import { notify } from "@/features/comms/notify";
import type { NotificationKindKey } from "@/features/comms/kinds";
import { getRolePolicy } from "@/features/workspaces/member-permissions";
import { createLogger } from "@/lib/logger";

import { parseGraph } from "../definition/schema-v2";
import { RUN_EXPIRED_CODE } from "../legacy-expiry";
import { effectiveApprovalPolicy } from "./approval-policy";
import { actorCanActOnRecords } from "./workflow-permissions";

/**
 * What people are told about automations: one that keeps failing, a step whose
 * outcome nobody knows, and approvals that wait for somebody. Run by the
 * automations job, so every way of failing or waiting is covered. No notice
 * carries candidate data.
 */

const log = createLogger("automation-health");

/** Older failures are not announced: nothing about them is news. */
const RECENT_MS = 7 * 24 * 3_600_000;
export const EXPIRING_SOON_MS = 4 * 3_600_000;

type Database = typeof db;

const FAILED = ["failed", "dead_letter"] as const;

/** Owners, admins and others who manage automations, by role. */
async function managers(workspaceId: string, database: Database) {
  const members = await activeMembers(workspaceId, database);
  const may = new Map<string, boolean>();
  for (const role of new Set(members.map((row) => row.role))) {
    const policy = await getRolePolicy(workspaceId, role, database);
    may.set(role, policy.permissions.includes("automations:manage"));
  }
  return members.filter((row) => may.get(row.role));
}

async function send(
  database: Database,
  input: {
    workspaceId: string;
    kind: NotificationKindKey;
    type: string;
    recipients: string[];
    dedupeKey: string;
    href: string;
    copy: string;
    values: Record<string, string>;
    now: Date;
  },
) {
  if (input.recipients.length === 0) return;
  await notify(
    {
      workspaceId: input.workspaceId,
      actorUserId: null,
      surface: "system",
      now: input.now,
      event: { kind: "team", type: input.kind, recipients: input.recipients, ownRecord: true },
      notificationType: input.type,
      dedupeKey: input.dedupeKey,
      href: input.href,
      copy: { key: input.copy, values: input.values },
    },
    database,
  );
}

/**
 * Failures since the last success reaching the automation's threshold start an
 * episode, announced once to its owner and to owners and admins. A success ends
 * it. True when this call announced one. Nothing is paused here.
 */
export async function evaluateWorkflowHealth(
  workspaceId: string,
  workflowId: string,
  options: { database?: Database; now?: Date } = {},
): Promise<boolean> {
  const now = options.now ?? new Date();
  return (options.database ?? db).transaction(async (tx) => {
    const database = tx as unknown as Database;
    // The lock makes two schedulers announce one episode once.
    const [definition] = await tx
      .select()
      .from(workflowDefinitions)
      .where(
        and(
          eq(workflowDefinitions.workspaceId, workspaceId),
          eq(workflowDefinitions.id, workflowId),
          isNull(workflowDefinitions.deletedAt),
        ),
      )
      .for("update");
    if (!definition) return false;
    const ofWorkflow = and(eq(workflowRuns.workspaceId, workspaceId), eq(workflowRuns.workflowId, workflowId));
    const [success] = await tx
      .select({ at: workflowRuns.finishedAt })
      .from(workflowRuns)
      .where(and(ofWorkflow, eq(workflowRuns.status, "succeeded"), isNotNull(workflowRuns.finishedAt)))
      .orderBy(desc(workflowRuns.finishedAt))
      .limit(1);

    let alertedAt = definition.lastAlertedAt;
    if (alertedAt && success?.at && success.at > alertedAt) alertedAt = null;

    let announced = false;
    if (!alertedAt) {
      const since = new Date(Math.max(now.getTime() - RECENT_MS, success?.at?.getTime() ?? 0));
      const failures = await tx
        .select({ id: workflowRuns.id })
        .from(workflowRuns)
        .where(
          and(
            ofWorkflow,
            inArray(workflowRuns.status, [...FAILED]),
            gt(workflowRuns.finishedAt, since),
            // Runs ended for their age say nothing about the automation today.
            or(isNull(workflowRuns.error), ne(workflowRuns.error, RUN_EXPIRED_CODE)),
          ),
        )
        .limit(definition.circuitBreakerThreshold);
      if (failures.length >= definition.circuitBreakerThreshold) {
        const people = await managers(workspaceId, database);
        const recipients = people
          .filter((row) => row.role === "owner" || row.role === "admin" || row.userId === definition.createdById)
          .map((row) => row.userId);
        alertedAt = now;
        announced = recipients.length > 0;
        await send(database, {
          workspaceId,
          kind: "system",
          type: "automation.failing",
          recipients,
          dedupeKey: `automation-failing:${workflowId}:${now.getTime()}`,
          href: "/dashboard/automations?tab=attention",
          copy: "automationFailing",
          values: { name: definition.name },
          now,
        });
      }
    }
    if (alertedAt?.getTime() !== definition.lastAlertedAt?.getTime()) {
      await tx
        .update(workflowDefinitions)
        .set({ lastAlertedAt: alertedAt, updatedAt: definition.updatedAt })
        .where(eq(workflowDefinitions.id, workflowId));
    }
    return announced;
  });
}

/** Which of these notices were already written, so a waiting record costs one query. */
async function alreadyTold(database: Database, keys: string[]): Promise<Set<string>> {
  if (keys.length === 0) return new Set();
  const rows = await database
    .selectDistinct({ key: notifications.dedupeKey })
    .from(notifications)
    .where(inArray(notifications.dedupeKey, keys));
  return new Set(rows.map((row) => row.key!));
}

/** A run that may or may not have acted: its owner is asked to check, once. */
async function announceUncertainRuns(database: Database, now: Date, workspaceId?: string) {
  const runs = await database
    .select({
      id: workflowRuns.id,
      workspaceId: workflowRuns.workspaceId,
      name: workflowDefinitions.name,
      createdById: workflowDefinitions.createdById,
    })
    .from(workflowRuns)
    .innerJoin(
      workflowDefinitions,
      and(eq(workflowDefinitions.id, workflowRuns.workflowId), isNull(workflowDefinitions.deletedAt)),
    )
    .where(
      and(
        eq(workflowRuns.logicalStatus, "uncertain"),
        gt(workflowRuns.finishedAt, new Date(now.getTime() - RECENT_MS)),
        isNull(workflowRuns.acknowledgedAt),
        workspaceId ? eq(workflowRuns.workspaceId, workspaceId) : undefined,
        sql`not exists (select 1 from ${notifications}
          where ${notifications.dedupeKey} = 'automation-uncertain:' || ${workflowRuns.id})`,
      ),
    )
    .limit(100);
  for (const run of runs) {
    const people = await managers(run.workspaceId, database);
    const owner = people.filter((row) => row.userId === run.createdById);
    await send(database, {
      workspaceId: run.workspaceId,
      kind: "operations",
      type: "automation.needs_reconciliation",
      recipients: (owner.length > 0 ? owner : people.filter((row) => row.role === "owner" || row.role === "admin")).map(
        (row) => row.userId,
      ),
      dedupeKey: `automation-uncertain:${run.id}`,
      href: `/dashboard/automations/runs/${run.id}`,
      copy: "automationUncertain",
      values: { name: run.name },
      now,
    });
  }
}

/**
 * Tell whoever may decide a waiting approval, and remind those who have not
 * voted when it is about to expire. When none of them can, its managers hear it.
 */
async function announceApprovals(database: Database, now: Date, workspaceId?: string) {
  const waiting = await database
    .select({
      executionId: workflowNodeExecutions.id,
      workspaceId: workflowNodeExecutions.workspaceId,
      nodeId: workflowNodeExecutions.nodeId,
      deadlineAt: workflowNodeExecutions.deadlineAt,
      inputSnapshot: workflowNodeExecutions.inputSnapshot,
      graph: workflowDefinitionVersions.graph,
      runId: workflowRuns.id,
      applicationId: workflowRuns.applicationId,
      candidateId: workflowRuns.candidateId,
      name: workflowDefinitions.name,
      createdById: workflowDefinitions.createdById,
    })
    .from(workflowNodeExecutions)
    .innerJoin(workflowRuns, eq(workflowRuns.id, workflowNodeExecutions.runId))
    .innerJoin(workflowDefinitionVersions, eq(workflowDefinitionVersions.id, workflowRuns.versionId))
    .innerJoin(
      workflowDefinitions,
      and(eq(workflowDefinitions.id, workflowRuns.workflowId), isNull(workflowDefinitions.deletedAt)),
    )
    .where(
      and(
        eq(workflowNodeExecutions.status, "waiting"),
        eq(workflowNodeExecutions.waitingKind, "approval"),
        eq(workflowRuns.logicalStatus, "waiting"),
        or(isNull(workflowNodeExecutions.deadlineAt), gt(workflowNodeExecutions.deadlineAt, now)),
        workspaceId ? eq(workflowNodeExecutions.workspaceId, workspaceId) : undefined,
      ),
    )
    .orderBy(workflowNodeExecutions.deadlineAt)
    .limit(200);

  const pending = waiting.flatMap((row) => {
    let node;
    try {
      node = parseGraph(row.graph).nodes.find((item) => item.type === "approval" && item.id === row.nodeId);
    } catch {
      return [];
    }
    if (node?.type !== "approval") return [];
    const eligible = effectiveApprovalPolicy(node, row.inputSnapshot).eligibleActorIds;
    // A new round of approvers is told again.
    const round = createHash("sha256").update([...eligible].sort().join()).digest("hex").slice(0, 16);
    const key = `automation-approval:${row.executionId}:${round}`;
    const soon = row.deadlineAt !== null && row.deadlineAt.getTime() - now.getTime() <= EXPIRING_SOON_MS;
    return [{ ...row, eligible, key, soon }];
  });
  const told = await alreadyTold(
    database,
    pending.flatMap((row) => [row.key, `${row.key}:expiring`, `${row.key}:stuck`]),
  );

  for (const row of pending) {
    const request = !told.has(row.key) && !told.has(`${row.key}:stuck`);
    const remind = row.soon && !told.has(`${row.key}:expiring`);
    if (!request && !remind) continue;
    const members = await activeMembers(row.workspaceId, database);
    const able: string[] = [];
    for (const { userId } of members) {
      if (!row.eligible.includes(userId)) continue;
      const scope = await actorCanActOnRecords(database, row.workspaceId, userId, row);
      if (scope.ok) able.push(userId);
    }
    const base = {
      workspaceId: row.workspaceId,
      values: { name: row.name },
      href: "/dashboard/approvals",
      now,
    };
    if (able.length === 0) {
      if (!request) continue;
      const people = await managers(row.workspaceId, database);
      await send(database, {
        ...base,
        kind: "approval",
        type: "automation.approval_requested",
        recipients: people
          .filter((item) => item.role === "owner" || item.role === "admin" || item.userId === row.createdById)
          .map((item) => item.userId),
        dedupeKey: `${row.key}:stuck`,
        href: `/dashboard/automations/runs/${row.runId}`,
        copy: "automationApprovalStuck",
      });
      continue;
    }
    if (request) {
      await send(database, {
        ...base,
        kind: "approval",
        type: "automation.approval_requested",
        recipients: able,
        dedupeKey: row.key,
        copy: "automationApprovalRequested",
      });
    }
    // A request made within the last hours already says it.
    if (remind && !request) {
      const votes = await database
        .select({ actorId: workflowApprovalVotes.actorId })
        .from(workflowApprovalVotes)
        .where(eq(workflowApprovalVotes.executionId, row.executionId));
      await send(database, {
        ...base,
        kind: "approval",
        type: "automation.approval_expiring",
        recipients: able.filter((id) => !votes.some((vote) => vote.actorId === id)),
        dedupeKey: `${row.key}:expiring`,
        copy: "automationApprovalExpiring",
      });
    }
  }
}

/** Everything above, for the automations job. One failure never stops the rest. */
export async function sweepAutomationNotices(
  options: { database?: Database; now?: Date; workspaceId?: string } = {},
): Promise<number> {
  if (isDemoMode()) return 0;
  const database = options.database ?? db;
  const now = options.now ?? new Date();
  const only = options.workspaceId;
  // Workflows that failed lately, and those whose episode may have ended.
  const failing = await database
    .selectDistinct({ workspaceId: workflowRuns.workspaceId, workflowId: workflowRuns.workflowId })
    .from(workflowRuns)
    .innerJoin(workflowDefinitions, eq(workflowDefinitions.id, workflowRuns.workflowId))
    .where(
      and(
        isNull(workflowDefinitions.deletedAt),
        only ? eq(workflowRuns.workspaceId, only) : undefined,
        or(
          and(
            isNull(workflowDefinitions.lastAlertedAt),
            inArray(workflowRuns.status, [...FAILED]),
            gt(workflowRuns.finishedAt, new Date(now.getTime() - 3_600_000)),
          ),
          and(
            eq(workflowRuns.status, "succeeded"),
            gt(workflowRuns.finishedAt, workflowDefinitions.lastAlertedAt),
          ),
        ),
      ),
    )
    .limit(200);
  let announced = 0;
  for (const { workspaceId, workflowId } of failing) {
    try {
      if (await evaluateWorkflowHealth(workspaceId, workflowId, { database, now })) announced += 1;
    } catch (error) {
      log.error({ err: error, workflowId }, "Automation health could not be evaluated");
    }
  }
  for (const step of [announceUncertainRuns, announceApprovals]) {
    try {
      await step(database, now, only);
    } catch (error) {
      log.error({ err: error }, "Automation notices could not be written");
    }
  }
  return announced;
}
