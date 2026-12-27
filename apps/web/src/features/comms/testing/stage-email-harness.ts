/**
 * Runs a matrix row through the real entry point of its surface. The test file
 * supplies the session mocks; nothing here replaces pipeline code.
 */
import { randomUUID } from "node:crypto";

import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";

import {
  applicationStageHistory,
  applications,
  candidatePortalNotifications,
  candidates,
  db,
  emailOutbox,
  emailSuppressions,
  jobStages,
  offers,
  workspaceSettings,
} from "@harly/db";

import {
  hireApplicationForApi,
  moveApplicationStageForApi,
  rejectApplicationForApi,
} from "@/features/applications/service";
import { rejectApplicationsAction } from "@/features/candidates/actions";
import { getActionHandler, type ActionContext } from "@/features/automations/registry";
import {
  bulkMoveApplications,
  emailCandidateStageUpdate,
  moveApplicationStage,
  updateApplicationStatus,
} from "@/features/pipeline/actions";
import { confirmAgentWriteAction } from "@/lib/ai/agent/write-actions";
import { candidatesTools } from "@/lib/mcp/tools/candidates";
import type { createPipelineFixture } from "@/test-support/pipeline-fixture";
import { allowAllActor } from "@/test-support/transition-actor";

import type { CandidateChoice, DecideInput } from "../decide";
import type { MatrixRow } from "./stage-email-matrix";

type Fixture = Awaited<ReturnType<typeof createPipelineFixture>>;

export type Prepared = {
  row: MatrixRow;
  jobId: string;
  stageIds: Record<string, string>;
  applications: { applicationId: string; candidateId: string }[];
  /** Outbox rows that exist before the action. */
  before: Set<string>;
  portalBefore: Set<string>;
};

export type Observed = {
  emails: (null | {
    kind: string;
    inHours: number | null;
    key: string;
    blocked?: true;
  })[];
  portal: { type: string; inHours: number | null } | null;
  refused: boolean;
  cancelsHeld: boolean;
};

const hoursFrom = (start: number, date: Date | null) => {
  const hours = date ? Math.round((date.getTime() - start) / 3_600_000) : 0;
  return hours > 0 ? hours : null;
};

async function outboxRows(fx: Fixture, target: { applicationId: string; candidateId: string }) {
  return db
    .select()
    .from(emailOutbox)
    .where(
      and(
        eq(emailOutbox.workspaceId, fx.workspaceId),
        sql`(${emailOutbox.payload}->>'applicationId' = ${target.applicationId} or ${emailOutbox.payload}->>'candidateId' = ${target.candidateId})`,
      ),
    )
    .orderBy(asc(emailOutbox.createdAt));
}

async function portalRows(candidateIds: string[]) {
  return db
    .select()
    .from(candidatePortalNotifications)
    .where(inArray(candidatePortalNotifications.candidateId, candidateIds));
}

export async function prepareRow(fx: Fixture, row: MatrixRow): Promise<Prepared> {
  const job = await fx.addJob();
  const stageIds = Object.fromEntries(
    Object.entries(job.stages).map(([kind, stage]) => [kind, stage!.id]),
  );
  const applicationsAdded: Prepared["applications"] = [];
  const offersSent = row.bulk?.offers ?? [false];
  for (const hasOffer of offersSent) {
    const added = await fx.addApplication({ jobId: job.jobId, stageId: stageIds[row.from]! });
    applicationsAdded.push(added);
    const status = hasOffer ? "sent" : row.offer;
    if (status) {
      await db.insert(offers).values({
        workspaceId: fx.workspaceId,
        applicationId: added.applicationId,
        candidateId: added.candidateId,
        jobId: job.jobId,
        status,
        title: "Fixture offer",
        createdById: fx.userId,
      });
    }
    if (row.start) {
      await rejectApplicationForApi({
        workspaceId: fx.workspaceId,
        applicationId: added.applicationId,
        actor: allowAllActor(fx.userId),
        rejection:
          row.start === "rejected"
            ? { sendEmail: false }
            : { sendEmail: true, emailDelayHours: row.start.heldHours },
      });
    }
    if (row.address === "none") {
      // Addresses are unique per workspace: free the empty one an earlier row took.
      await db
        .update(candidates)
        .set({ email: sql`${candidates.id}::text || '@example.test'` })
        .where(and(eq(candidates.workspaceId, fx.workspaceId), eq(candidates.email, "")));
      await db.update(candidates).set({ email: "" }).where(eq(candidates.id, added.candidateId));
    } else if (row.address) {
      const [candidate] = await db
        .select({ email: candidates.email })
        .from(candidates)
        .where(eq(candidates.id, added.candidateId));
      await db.insert(emailSuppressions).values({
        workspaceId: fx.workspaceId,
        email: candidate!.email,
        reason: row.address === "bounced" ? "bounce" : "unsubscribe",
      });
    }
  }
  if (row.stageOff) {
    await db
      .update(jobStages)
      .set({ emailConfig: { candidateUpdatesEnabled: false } })
      .where(eq(jobStages.id, stageIds[row.to ?? row.from]!));
  }
  await db
    .insert(workspaceSettings)
    .values({
      organizationId: fx.workspaceId,
      portalShowApplicationStatus: !row.portalStatusHidden,
    })
    .onConflictDoUpdate({
      target: workspaceSettings.organizationId,
      set: { portalShowApplicationStatus: !row.portalStatusHidden },
    });

  const before = new Set<string>();
  for (const target of applicationsAdded) {
    for (const found of await outboxRows(fx, target)) before.add(found.id);
  }
  const portalBefore = new Set(
    (await portalRows(applicationsAdded.map((a) => a.candidateId))).map((found) => found.id),
  );
  return { row, jobId: job.jobId, stageIds, applications: applicationsAdded, before, portalBefore };
}

/**
 * The same question put to `decide()`, before the action runs. This mapping of
 * entry point to event and choice is what a caller of `decide()` implements.
 */
export function decideInputs(fx: Fixture, prepared: Prepared): DecideInput[] {
  const { row, stageIds } = prepared;
  const choice: CandidateChoice =
    row.send === undefined ? "default" : row.send ? "send" : "skip";
  return prepared.applications.map(({ applicationId, candidateId }) => {
    const base = {
      workspaceId: fx.workspaceId,
      actorUserId: fx.userId,
      surface: row.surface,
      choice,
    };
    const current = stageIds[row.start ? "rejected" : row.from]!;
    switch (row.action) {
      case "automation_email":
        return {
          ...base,
          event: {
            kind: "candidate_message",
            applicationId,
            candidateId,
            purpose: "automation",
            transactional: false,
          },
        };
      case "reject":
        return {
          ...base,
          event: {
            kind: "rejection",
            applicationId,
            toStageId: stageIds.rejected!,
            delayMinutes: (row.delayHours ?? 0) * 60,
          },
        };
      case "reactivate":
        return {
          ...base,
          // Not asking to send is the surface's default, not a refusal.
          choice: row.send ? "send" : "default",
          event: { kind: "reactivation", applicationId, toStageId: stageIds[row.from]! },
        };
      default:
        return {
          ...base,
          // A move into a rejected stage: only an explicit "send" emails.
          choice: row.to === "rejected" && !row.send ? "default" : choice,
          event: {
            kind: "stage_move",
            applicationId,
            fromStageId: current,
            toStageId:
              row.action === "hire"
                ? stageIds.hired!
                : row.action === "withdraw"
                  ? current
                  : stageIds[row.to!]!,
          },
        };
    }
  });
}

const tool = (name: string) => candidatesTools.find((found) => found.name === name)!;

async function automationStep(
  fx: Fixture,
  prepared: Prepared,
  type: "move_stage" | "set_status" | "send_email",
  input: Record<string, unknown>,
  effectKey: string,
) {
  const { applicationId, candidateId } = prepared.applications[0]!;
  const handler = getActionHandler(type)!;
  const ctx: ActionContext = {
    workspaceId: fx.workspaceId,
    database: db,
    actorUserId: fx.userId,
    triggerEvent: "application.created",
    triggerPayload: { applicationId, candidateId },
    effectKey,
    runId: randomUUID(),
    target: {
      applicationId,
      candidateId,
      jobId: prepared.jobId,
      interviewId: null,
      offerId: null,
    },
  };
  const result = await handler.run(handler.schema.parse(input), ctx);
  return result.success;
}

/** Returns false when the entry point refused. */
async function act(fx: Fixture, prepared: Prepared, effectKey: string): Promise<boolean> {
  const { row, stageIds } = prepared;
  const { workspaceId } = fx;
  const ids = prepared.applications.map((found) => found.applicationId);
  const applicationId = ids[0]!;
  const toStageId = row.to ? stageIds[row.to]! : "";
  const actor = allowAllActor(fx.userId);
  const rejectionBody = {
    ...(row.send === undefined ? {} : { sendEmail: row.send }),
    ...(row.delayHours ? { emailDelayHours: row.delayHours } : {}),
  };
  const mcp = async (name: string, input: Record<string, unknown>) => {
    await tool(name).run(tool(name).input.parse(input), { workspaceId } as never);
    return true;
  };

  if (row.action === "automation_email") {
    return automationStep(
      fx,
      prepared,
      "send_email",
      { subject: "Fixture subject", body: "Fixture body" },
      effectKey,
    );
  }

  switch (row.surface) {
    case "dashboard": {
      const choice = row.send === undefined ? {} : { notifyCandidate: row.send };
      if (row.action === "move") {
        const result = row.bulk
          ? await bulkMoveApplications({ workspaceId, applicationIds: ids, toStageId, ...choice })
          : await moveApplicationStage({
              workspaceId,
              applicationId,
              fromStageId: null,
              toStageId,
              ...choice,
            });
        return result.success;
      }
      if (row.action === "email_after") {
        await moveApplicationStage({
          workspaceId,
          applicationId,
          fromStageId: null,
          toStageId,
          notifyCandidate: false,
        });
        return (await emailCandidateStageUpdate({ workspaceId, applicationId, stageId: toStageId }))
          .success;
      }
      if (row.action === "reject") {
        return (
          await rejectApplicationsAction({
            applicationIds: ids,
            reasonCode: "other",
            sendEmail: row.send!,
            ...(row.delayHours ? { emailDelayHours: row.delayHours } : {}),
          })
        ).success;
      }
      return (
        await updateApplicationStatus({
          workspaceId,
          applicationIds: ids,
          status:
            row.action === "hire" ? "hired" : row.action === "withdraw" ? "withdrawn" : "active",
          ...(row.action === "reactivate" && row.send !== undefined
            ? { reactivation: { sendEmail: row.send } }
            : {}),
        })
      ).success;
    }
    case "api": {
      const base = { workspaceId, applicationId, actor };
      try {
        if (row.action === "move") {
          await moveApplicationStageForApi({
            ...base,
            toStageId,
            ...(row.send === undefined ? {} : { rejection: rejectionBody }),
          });
        } else if (row.action === "hire") {
          await hireApplicationForApi(base);
        } else {
          await rejectApplicationForApi({ ...base, rejection: rejectionBody });
        }
        return true;
      } catch {
        return false;
      }
    }
    case "mcp":
      if (row.action === "move") {
        return row.bulk
          ? mcp("applications_bulk_move", { applicationIds: ids, stageId: toStageId })
          : mcp("applications_move_stage", { applicationId, stageId: toStageId });
      }
      if (row.action === "reject") {
        return mcp("applications_reject", {
          applicationIds: ids,
          reasonCode: "other",
          ...rejectionBody,
        });
      }
      return mcp("applications_set_status", {
        applicationIds: ids,
        status: "active",
        ...(row.send === undefined ? {} : { sendEmail: row.send }),
      });
    case "ai_chat":
      return (
        await (row.action === "move"
          ? confirmAgentWriteAction("moveCandidateStage", { applicationId, toStageId })
          : confirmAgentWriteAction("rejectCandidate", {
              applicationId,
              reasonCode: "other",
              sendEmail: row.send,
            }))
      ).success;
    case "automation": {
      if (row.action === "move") {
        return automationStep(
          fx,
          prepared,
          "move_stage",
          { toStageId, ...(row.send === undefined ? {} : { sendEmail: row.send }) },
          effectKey,
        );
      }
      const status = {
        reject: "rejected",
        hire: "hired",
        withdraw: "withdrawn",
        reactivate: "active",
      }[row.action as "reject" | "hire" | "withdraw" | "reactivate"];
      return automationStep(
        fx,
        prepared,
        "set_status",
        { status, ...(row.send === undefined ? {} : { sendEmail: row.send }) },
        effectKey,
      );
    }
  }
}

export async function runRow(
  fx: Fixture,
  prepared: Prepared,
  /** The real outbox worker, to show the suppression refusal. */
  deliver: (ids: string[]) => Promise<unknown>,
): Promise<Observed> {
  const effectKey = `matrix:${randomUUID()}`;
  const start = Date.now();
  const accepted = await act(fx, prepared, effectKey);

  const emails: Observed["emails"] = [];
  let cancelsHeld = false;
  for (const target of prepared.applications) {
    let rows = await outboxRows(fx, target);
    cancelsHeld ||= rows.some(
      (found) => prepared.before.has(found.id) && found.status === "cancelled",
    );
    rows = rows.filter((found) => !prepared.before.has(found.id));
    if (rows.length > 1) throw new Error(`${prepared.row.name}: ${rows.length} emails queued`);
    const [queued] = rows;
    if (!queued) {
      emails.push(null);
      continue;
    }
    let blocked = false;
    if (prepared.row.address === "bounced" || queued.kind === "automation.email") {
      if (prepared.row.address) {
        await deliver([queued.id]);
        const [after] = await db
          .select({ status: emailOutbox.status, lastError: emailOutbox.lastError })
          .from(emailOutbox)
          .where(eq(emailOutbox.id, queued.id));
        blocked = after!.status === "failed" && after!.lastError!.startsWith("Not sent:");
      }
    }
    const [history] = await db
      .select({ id: applicationStageHistory.id })
      .from(applicationStageHistory)
      .where(eq(applicationStageHistory.applicationId, target.applicationId))
      .orderBy(desc(applicationStageHistory.createdAt))
      .limit(1);
    emails.push({
      kind: queued.kind,
      inHours: hoursFrom(start, queued.sendAt),
      key:
        queued.dedupeKey === effectKey
          ? "effect"
          : queued.dedupeKey === `pipeline:${history!.id}`
            ? "history"
            : queued.dedupeKey,
      ...(blocked ? { blocked: true as const } : {}),
    });
  }

  const notices = (await portalRows(prepared.applications.map((a) => a.candidateId))).filter(
    (found) => !prepared.portalBefore.has(found.id),
  );
  const [notice] = notices;
  if (notice && notices.length !== prepared.applications.length) {
    throw new Error(`${prepared.row.name}: ${notices.length} portal notices`);
  }
  const [application] = await db
    .select({ status: applications.status })
    .from(applications)
    .where(eq(applications.id, prepared.applications[0]!.applicationId));
  const refused =
    !accepted &&
    // "Email candidate" refusing leaves the quiet move in place.
    (prepared.row.action === "email_after" || application!.status === "active");

  return {
    emails,
    portal: notice ? { type: notice.type, inHours: hoursFrom(start, notice.createdAt) } : null,
    refused,
    cancelsHeld,
  };
}
