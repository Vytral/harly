/** The ways a rejection can be on hold, and what may differ in each. */

import { and, eq } from "drizzle-orm";

import { db, emailOutbox, interviewInvitations } from "@harly/db";

import type { ApplicationTransition } from "@/features/applications/transitions";
import { allowAllActor } from "@/test-support/transition-actor";

import type { Reveals } from "./surface";

import { moveNotice, settle, type World, type WorldOptions } from "./worlds";

/**
 * `held`: as the hold left it. `before`: a minute before the notice is due.
 * `after`: the notice is due. `swept`: the jobs that follow it have run.
 */
export type Phase = "held" | "before" | "after" | "swept";

export type Variant = {
  name: string;
  world?: WorldOptions;
  /** Done to both worlds before the rejection. */
  both?: (world: World) => Promise<void>;
  active?: (world: World) => Promise<void>;
  rejected: (world: World) => Promise<void>;
  /** Whether the candidate ever hears of the rejection. */
  told: boolean;
  phases: Phase[];
  /** What a recruiter does to the active world when a phase starts. */
  activeAt?: Partial<Record<Phase, (world: World) => Promise<void>>>;
  /** Surfaces that start to differ later here than they do by default. */
  later?: Record<string, Reveals>;
  /**
   * Differences that are intended or accepted. Each needs a reason, and fails
   * the variant when it stops happening so the list cannot go stale.
   */
  known?: Array<{ surface: string; phases: Phase[]; path: RegExp; reason: string }>;
};

export const PHASE_ORDER: Phase[] = ["held", "before", "after", "swept"];

export async function transition(world: World, change: ApplicationTransition) {
  const { transitionApplications } = await import("@/features/applications/transitions");
  await transitionApplications({
    workspaceId: world.workspaceId,
    actor: allowAllActor(world.userId),
    applicationIds: [world.ids.application],
    transition: change,
  });
  await settle();
}

const reject = (world: World, emailDelayHours: 1 | 4 | 24 = 24) =>
  transition(world, {
    kind: "reject",
    rejection: { reasonCode: "other", templateId: null, sendEmail: true, emailDelayHours },
  });

/** The same rejection made by a background run over a selection, then its undo. */
async function bulkReject(world: World) {
  const { memberActor } = await import("@/features/bulk/actor");
  const { previewBulk, startBulk } = await import("@/features/bulk/service");
  const { runBulkTick } = await import("@/features/bulk/worker");
  const actor = (await memberActor(world.workspaceId, world.userId))!;
  const params = { action: "reject", reasonCode: "other", templateId: null, sendEmail: true, emailDelayHours: 24 };
  const preview = await previewBulk(actor, { params, selection: { kind: "ids", applicationIds: [world.ids.application] } });
  if (!preview.ok) throw new Error(preview.error);
  const started = await startBulk(actor, {
    params,
    ids: preview.value.ids,
    versions: preview.value.versions,
    idempotencyKey: `secrecy-${world.workspaceId}`,
  });
  if (!started.ok) throw new Error(started.error);
  await runBulkTick({ operationId: started.value.operationId });
  await settle();
  return { actor, operationId: started.value.operationId };
}

const pipelineRejection = (world: World) =>
  and(eq(emailOutbox.workspaceId, world.workspaceId), eq(emailOutbox.kind, "pipeline.rejected"));

export async function applyPhase(world: World, phase: Phase) {
  if (phase === "before") await moveNotice(world, new Date(Date.now() + 60_000));
  if (phase === "after") await moveNotice(world, new Date(Date.now() - 10_000));
  // Past the grace the sweeps give the rejection email to leave first.
  if (phase === "swept") await moveNotice(world, new Date(Date.now() - 6 * 60_000));
}

const TOLD: Phase[] = ["held", "before", "after", "swept"];

async function cancelInterview(world: World) {
  const { closeInterview } = await import("@/features/interviews/lifecycle");
  await closeInterview({ workspaceId: world.workspaceId, actorUserId: world.userId, via: "system" }, world.ids.interview, "canceled");
  await settle();
}

/** The recruiter retires the step the application was in, or was rejected from. */
async function archiveStep(world: World, from = "interview", into = "screening") {
  const { archiveStage } = await import("@/features/pipeline/stage-lifecycle");
  const stageId = (kind: string) => [...world.labels].find(([, label]) => label === `job stage ${kind}`)![0];
  await archiveStage({
    workspaceId: world.workspaceId,
    jobId: world.ids.job,
    actorUserId: world.userId,
    stageId: stageId(from),
    mergeIntoStageId: stageId(into),
  });
}

/** What a recruiter does to a booking link, as the cron does to interviews. */
async function revokeInvitations(world: World) {
  await db
    .update(interviewInvitations)
    .set({ tokenVersion: 2 })
    .where(eq(interviewInvitations.workspaceId, world.workspaceId));
}

const REVOKED_STATUS = /\.(stored|invitations)\[\d+\]\.status$/;

export const variants: Variant[] = [
  { name: "held by hours", rejected: (world) => reject(world), told: true, phases: TOLD },
  {
    // A review session holds minutes, which the transition cannot ask for yet.
    name: "held by minutes",
    rejected: async (world) => {
      await reject(world, 1);
      await moveNotice(world, new Date(Date.now() + 8 * 60_000));
    },
    told: true,
    phases: TOLD,
  },
  {
    name: "email failed",
    rejected: async (world) => {
      await reject(world);
      await db.update(emailOutbox).set({ status: "failed", attempts: 5 }).where(pipelineRejection(world));
    },
    told: true,
    phases: TOLD,
    // No rejection email: only the pages tell, and the cron jobs after them.
    later: {
      "candidate emails and calendar files": "swept",
      "automations started by the rejection": "swept",
      "confirm interview attendance": "swept",
      "ask to reschedule an interview": "swept",
      "document actions": "swept",
    },
  },
  {
    name: "email cancelled",
    rejected: async (world) => {
      await reject(world);
      const [row] = await db.select({ id: emailOutbox.id }).from(emailOutbox).where(pipelineRejection(world));
      const { cancelDelivery } = await import("@/features/email-outbox/service");
      await cancelDelivery({ workspaceId: world.workspaceId, id: row!.id });
    },
    // The sweep still takes the interview off; to the candidate that is a
    // recruiter cancelling one.
    activeAt: {
      swept: async (world) => {
        await cancelInterview(world);
        await revokeInvitations(world);
      },
    },
    told: false,
    phases: ["held", "before", "swept"],
    // Accepted: waiting ends when the notice was due, so that a cancelled email
    // does not keep the candidate from ever applying again, although the portal
    // goes on showing the first application.
    known: [
      { surface: "apply again from the portal", phases: ["swept"], path: /^\$\.(ok|error)$/, reason: "re-applying opens up once the notice was due" },
      { surface: "apply again from the public API", phases: ["swept"], path: /^\$\.mail/, reason: "the second application is confirmed by email" },
      {
        surface: "candidate links, first entry and the repeated application notice",
        phases: ["swept"],
        path: /^\$\.(mails|opened|links)/,
        reason: "applying again is accepted then, so there is no repeated application to be told about",
      },
      { surface: "withdraw the application", phases: ["swept"], path: /^\$\.mail/, reason: "the mailbox holds the second application's confirmation" },
      {
        surface: "invitation reminders, expiry and unfinished bookings",
        phases: ["swept"],
        path: /^\$\.(reminded|expired|mail|told|seen)/,
        reason: "the open link is revoked when the notice was due, so it is neither reminded nor expired",
      },
      // The same revocation, read back beside what pressing a button did.
      ...[
        "asking for other times",
        "booking a time",
        "moving a booked interview",
        "asking the team for a change",
        "cancelling and booking again",
      ].map((surface) => ({
        surface,
        phases: ["swept" as const],
        path: REVOKED_STATUS,
        reason: "the open link is revoked when the notice was due",
      })),
    ],
  },
  { name: "held, rejected by a background run", rejected: async (world) => void (await bulkReject(world)), told: true, phases: TOLD },
  {
    name: "background rejection undone",
    rejected: async (world) => {
      const { actor, operationId } = await bulkReject(world);
      const { undoBulk } = await import("@/features/bulk/service");
      const { runBulkTick } = await import("@/features/bulk/worker");
      const undone = await undoBulk(actor, operationId);
      if (!undone.ok) throw new Error(undone.error);
      await runBulkTick({ operationId: undone.value.operationId });
      await settle();
    },
    told: false,
    phases: ["held", "swept"],
  },
  {
    name: "rejection undone",
    rejected: async (world) => {
      await reject(world);
      await transition(world, { kind: "reactivate", sendEmail: false });
    },
    told: false,
    phases: ["held", "swept"],
  },
  {
    name: "rejected again after an undo",
    rejected: async (world) => {
      await reject(world);
      await transition(world, { kind: "reactivate", sendEmail: false });
      await reject(world);
    },
    told: true,
    phases: ["held", "before", "after"],
  },
  {
    name: "stage archived while held",
    active: (world) => archiveStep(world),
    rejected: async (world) => {
      await reject(world);
      await archiveStep(world);
    },
    told: true,
    phases: ["held", "before", "after"],
  },
  {
    // The step it moved into is retired too.
    name: "stage archived twice while held",
    active: async (world) => {
      await archiveStep(world);
      await archiveStep(world, "screening", "applied");
    },
    rejected: async (world) => {
      await reject(world);
      await archiveStep(world);
      await archiveStep(world, "screening", "applied");
    },
    told: true,
    phases: ["held", "after"],
  },
  {
    name: "second application",
    // Another application stays open, so the resume can always be replaced.
    later: { "replace the resume": "never" },
    world: { secondApplication: true },
    rejected: (world) => reject(world),
    told: true,
    phases: TOLD,
  },
  {
    name: "withdrawn while held",
    active: (world) => transition(world, { kind: "withdraw" }),
    rejected: async (world) => {
      await reject(world);
      await transition(world, { kind: "withdraw" });
    },
    told: false,
    phases: ["held", "swept"],
  },
  {
    name: "application status hidden from the portal",
    world: { showStatus: false },
    rejected: (world) => reject(world),
    told: true,
    phases: TOLD,
    later: { "where you stand (dashboard)": "never" },
  },
  {
    name: "response date passed",
    world: { enteredDaysAgo: 40 },
    rejected: (world) => reject(world),
    told: true,
    phases: TOLD,
  },
  {
    name: "job closed",
    world: { jobClosed: true },
    rejected: (world) => reject(world),
    told: true,
    phases: TOLD,
    // Nothing is expected of a closed job, and it cannot be applied to again.
    later: {
      "where you stand (dashboard)": "never",
      "portal job detail (apply again)": "never",
      "apply again from the portal": "never",
      // A closed job takes no more bookings, whatever the application.
      "a link that offers held times": "never",
      "booking invitation email": "never",
    },
    // Told, the open link is revoked: the page says "closed" either way.
    known: [
      {
        surface: "asking for other times",
        phases: ["after", "swept"],
        path: REVOKED_STATUS,
        reason: "the open link is revoked once the notice is due",
      },
    ],
  },
  {
    // Cancelled with the decision, so that nobody turns up. A recruiter
    // cancelling the same interview is what it has to look like.
    name: "interview before the notice",
    world: { interviewInHours: 2 },
    active: cancelInterview,
    rejected: (world) => reject(world, 4),
    told: true,
    phases: TOLD,
    // Both interviews are cancelled, so answering them looks the same for good.
    later: {
      "confirm interview attendance": "never",
      "ask to reschedule an interview": "never",
      "document actions": "never",
    },
  },
  {
    name: "reminder due while held",
    world: { interviewInHours: 20 },
    rejected: (world) => reject(world, 4),
    told: true,
    phases: ["held", "before", "after"],
  },
  {
    name: "stage email still queued",
    both: async (world) => {
      const { enqueueEmailOutbox } = await import("@/lib/email/outbox-processor");
      await enqueueEmailOutbox(
        world.workspaceId,
        "pipeline.stage",
        {
          candidateEmail: world.email,
          candidateName: "Casey Doe",
          applicationId: world.ids.application,
          jobTitle: "Backend Engineer",
          stageId: [...world.labels].find(([, label]) => label === "job stage interview")![0],
          stageName: "Interview",
          workspaceName: "Northwind",
          type: "stage",
        },
        `pipeline:queued-${world.workspaceId}`,
        world.userId,
      );
    },
    rejected: (world) => reject(world),
    told: true,
    phases: ["held", "before"],
  },
];
