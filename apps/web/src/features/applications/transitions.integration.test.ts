import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, asc, eq } from "drizzle-orm";

import {
  activityEvents,
  applicationStageHistory,
  applications,
  candidatePortalNotifications,
  db,
  domainEventOutbox,
  emailOutbox,
  jobStages,
  jobs,
  offers,
  signatureEnvelopes,
  signatureRecipients,
} from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";
import { allowAllActor } from "@/test-support/transition-actor";

const webhooks = vi.hoisted(() => ({
  emitWebhookEvent: vi.fn(async () => undefined),
  webhookOptionsAfterPersist: (persisted: { eventId: string }) => ({
    skipDomainEvent: true,
    eventId: persisted.eventId,
  }),
}));
vi.mock("@/server/webhooks/emit", () => webhooks);
const mail = vi.hoisted(() => ({
  sendPipelineEmails: vi.fn<
    (workspaceId: string, emails: unknown[]) => Promise<{ queued: number; sent: number; failed: number }>
  >(async () => ({ queued: 0, sent: 0, failed: 0 })),
}));
vi.mock("@/features/pipeline/emails", () => mail);
const esign = vi.hoisted(() => ({ archiveSubmissionIdempotent: vi.fn<(ctx: unknown, id: string) => Promise<boolean>>(async () => true) }));
vi.mock("@/lib/esign/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/esign/client")>()),
  freshEsignContext: vi.fn(async () => ({})),
  archiveSubmissionIdempotent: esign.archiveSubmissionIdempotent,
}));
vi.mock("@/server/events/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/events/emit")>()),
  publishPersistedDomainEvents: vi.fn(async () => undefined),
}));

import { ConcurrencyConflictError } from "@/lib/concurrent";

import {
  TransitionError,
  transitionApplications,
  type TransitionActor,
} from "./transitions";

type SentEmail = {
  type: string;
  applicationId: string;
  stageId?: string;
  stageName?: string;
  templateId?: string | null;
  sendAt?: Date;
};

describe.skipIf(!runPipelineIntegration)("application transitions (database)", () => {
  let fx: PipelineFixture;
  let actor: TransitionActor;

  beforeAll(async () => {
    fx = await createPipelineFixture();
    actor = allowAllActor(fx.userId);
  });
  afterAll(async () => {
    await fx?.cleanup();
  });
  beforeEach(() => {
    webhooks.emitWebhookEvent.mockClear();
    mail.sendPipelineEmails.mockClear();
    esign.archiveSubmissionIdempotent.mockClear();
    esign.archiveSubmissionIdempotent.mockResolvedValue(true);
  });

  async function app(applicationId: string) {
    const [row] = await db.select().from(applications).where(eq(applications.id, applicationId));
    return row!;
  }
  async function newApplication(stageId: string, input: { jobId?: string; status?: "active" | "hired" | "rejected" | "withdrawn" } = {}) {
    return fx.addApplication({ stageId, ...input });
  }
  function emailsSent(): SentEmail[] {
    return mail.sendPipelineEmails.mock.calls.flatMap((call) => call[1] as SentEmail[]);
  }
  function webhookNames(): string[] {
    return webhooks.emitWebhookEvent.mock.calls.map((call) => (call as unknown as [string, string])[1]);
  }
  async function activityTypes(applicationId: string) {
    const rows = await db
      .select({ type: activityEvents.type })
      .from(activityEvents)
      .where(eq(activityEvents.entityId, applicationId))
      .orderBy(asc(activityEvents.createdAt));
    return rows.map((row) => row.type);
  }

  describe("reject", () => {
    it("records the decision, history, activity, canonical events and only emails when asked", async () => {
      const { applicationId, candidateId } = await newApplication(fx.stages.screening!.id);

      const result = await transitionApplications({
        workspaceId: fx.workspaceId,
        actor,
        applicationIds: [applicationId],
        transition: {
          kind: "reject",
          rejection: { reasonCode: "skills_mismatch", note: "Needs more depth", sendEmail: true },
        },
      });

      expect(result.applications[0]!.changed).toBe(true);
      const row = await app(applicationId);
      expect(row).toMatchObject({
        status: "rejected",
        currentStageId: fx.stages.rejected!.id,
        rejectionReasonCode: "skills_mismatch",
        rejectionNote: "Needs more depth",
        rejectedById: fx.userId,
      });
      expect(row.rejectedAt).not.toBeNull();

      const history = await db
        .select({ to: applicationStageHistory.toStageId, by: applicationStageHistory.movedById })
        .from(applicationStageHistory)
        .where(eq(applicationStageHistory.applicationId, applicationId));
      expect(history.some((h) => h.to === fx.stages.rejected!.id && h.by === fx.userId)).toBe(true);
      expect(await activityTypes(applicationId)).toEqual(
        expect.arrayContaining(["stage.changed", "application.rejected"]),
      );

      // One canonical payload for every event, with ids automation filters read.
      expect(webhookNames()).toEqual([
        "application.stage_changed",
        "application.status_changed",
        "application.rejected",
      ]);
      for (const call of webhooks.emitWebhookEvent.mock.calls) {
        const [, , data] = call as unknown as [string, string, Record<string, Record<string, unknown>>];
        expect(data.application).toMatchObject({
          id: applicationId,
          jobId: fx.jobId,
          candidateId,
          status: "rejected",
          currentStageId: fx.stages.rejected!.id,
        });
        expect(data.candidate).toEqual({ id: candidateId });
        expect(data.job).toEqual({ id: fx.jobId });
      }
      const outbox = await db
        .select({ name: domainEventOutbox.eventName })
        .from(domainEventOutbox)
        .where(eq(domainEventOutbox.aggregateId, applicationId));
      expect(outbox.map((o) => o.name).sort()).toEqual([
        "application.rejected",
        "application.stage_changed",
        "application.status_changed",
      ]);

      expect(emailsSent()).toEqual([
        expect.objectContaining({ type: "rejected", applicationId }),
      ]);
      const notifications = await db
        .select({ type: candidatePortalNotifications.type })
        .from(candidatePortalNotifications)
        .where(eq(candidatePortalNotifications.candidateId, candidateId));
      expect(notifications.map((n) => n.type)).toEqual(["application_rejected"]);
    });

    it("holds the rejection email back for the chosen delay, and only when emailing", async () => {
      const held = await newApplication(fx.stages.screening!.id);
      const before = Date.now();
      await transitionApplications({
        workspaceId: fx.workspaceId,
        actor,
        applicationIds: [held.applicationId],
        transition: { kind: "reject", rejection: { reasonCode: "other", sendEmail: true, emailDelayHours: 4 } },
      });
      const [email] = emailsSent();
      expect(email).toMatchObject({ type: "rejected", applicationId: held.applicationId, stageId: fx.stages.rejected!.id });
      expect(email!.sendAt!.getTime()).toBeGreaterThanOrEqual(before + 4 * 3600_000);

      mail.sendPipelineEmails.mockClear();
      const quiet = await newApplication(fx.stages.screening!.id);
      await transitionApplications({
        workspaceId: fx.workspaceId,
        actor,
        applicationIds: [quiet.applicationId],
        transition: { kind: "reject", rejection: { reasonCode: "other", sendEmail: false, emailDelayHours: 4 } },
      });
      expect(emailsSent()).toEqual([]);
    });

    it("sends no rejection email when sendEmail is false", async () => {
      const { applicationId } = await newApplication(fx.stages.screening!.id);
      await transitionApplications({
        workspaceId: fx.workspaceId,
        actor,
        applicationIds: [applicationId],
        transition: { kind: "reject", rejection: { reasonCode: "other", sendEmail: false } },
      });
      expect(emailsSent()).toEqual([]);
      expect((await app(applicationId)).status).toBe("rejected");
    });

    it("refuses an unknown reason without touching the application", async () => {
      const { applicationId } = await newApplication(fx.stages.screening!.id);
      await expect(
        transitionApplications({
          workspaceId: fx.workspaceId,
          actor,
          applicationIds: [applicationId],
          transition: { kind: "reject", rejection: { reasonCode: "made_up", sendEmail: false } },
        }),
      ).rejects.toMatchObject({ code: "chooseRejectionReason" });
      expect((await app(applicationId)).status).toBe("active");
    });

    it("is a no-op for an application that is already rejected", async () => {
      const { applicationId } = await newApplication(fx.stages.rejected!.id, { status: "rejected" });
      const result = await transitionApplications({
        workspaceId: fx.workspaceId,
        actor,
        applicationIds: [applicationId],
        transition: { kind: "reject", rejection: { reasonCode: "other", sendEmail: true } },
      });
      expect(result.applications[0]!.changed).toBe(false);
      expect(webhooks.emitWebhookEvent).not.toHaveBeenCalled();
      expect(emailsSent()).toEqual([]);
    });

    it("closes the application's open offers and revokes a DocuSeal request", async () => {
      const { applicationId, candidateId } = await newApplication(fx.stages.offer!.id);
      const [offer] = await db
        .insert(offers)
        .values({
          workspaceId: fx.workspaceId,
          applicationId,
          candidateId,
          jobId: fx.jobId,
          status: "sent",
          title: "Offer",
          createdById: fx.userId,
          esignSubmissionId: "ds-1",
        })
        .returning({ id: offers.id });

      await transitionApplications({
        workspaceId: fx.workspaceId,
        actor,
        applicationIds: [applicationId],
        transition: { kind: "reject", rejection: { reasonCode: "other", sendEmail: false } },
      });

      const [closed] = await db.select().from(offers).where(eq(offers.id, offer!.id));
      expect(closed).toMatchObject({ status: "withdrawn" });
      expect(closed!.decidedAt).not.toBeNull();
      expect(esign.archiveSubmissionIdempotent).toHaveBeenCalledWith(expect.anything(), "ds-1");
      expect(await activityTypes(applicationId)).toContain("offer.withdrawn");
    });

    it("rolls everything back when a signing request cannot be revoked", async () => {
      const { applicationId, candidateId } = await newApplication(fx.stages.offer!.id);
      const [offer] = await db
        .insert(offers)
        .values({
          workspaceId: fx.workspaceId,
          applicationId,
          candidateId,
          jobId: fx.jobId,
          status: "sent",
          title: "Offer",
          createdById: fx.userId,
          esignSubmissionId: "ds-2",
        })
        .returning({ id: offers.id });
      esign.archiveSubmissionIdempotent.mockResolvedValue(false);

      await expect(
        transitionApplications({
          workspaceId: fx.workspaceId,
          actor,
          applicationIds: [applicationId],
          transition: { kind: "reject", rejection: { reasonCode: "other", sendEmail: true } },
        }),
      ).rejects.toMatchObject({ code: "offerSigningRevocationFailed" });

      expect((await app(applicationId)).status).toBe("active");
      const [stillOpen] = await db.select({ status: offers.status }).from(offers).where(eq(offers.id, offer!.id));
      expect(stillOpen!.status).toBe("sent");
      expect(webhooks.emitWebhookEvent).not.toHaveBeenCalled();
      expect(emailsSent()).toEqual([]);
    });
  });

  describe("move", () => {
    it("refuses a rejected or hired destination with decisionRequired and changes nothing", async () => {
      const { applicationId } = await newApplication(fx.stages.screening!.id);
      for (const [stage, decision] of [
        [fx.stages.rejected!, "rejected"],
        [fx.stages.hired!, "hired"],
      ] as const) {
        const error = await transitionApplications({
          workspaceId: fx.workspaceId,
          actor,
          applicationIds: [applicationId],
          transition: { kind: "move", toStageId: stage.id },
        }).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(TransitionError);
        expect(error).toMatchObject({ code: "decisionRequired", decision });
      }
      const row = await app(applicationId);
      expect(row).toMatchObject({ status: "active", currentStageId: fx.stages.screening!.id });
      expect(webhooks.emitWebhookEvent).not.toHaveBeenCalled();
    });

    it("authorizes the plain move before refusing the decision", async () => {
      const { applicationId } = await newApplication(fx.stages.screening!.id);
      const authorize = vi.fn(async () => undefined);
      await transitionApplications({
        workspaceId: fx.workspaceId,
        actor: { userId: fx.userId, authorize },
        applicationIds: [applicationId],
        transition: { kind: "move", toStageId: fx.stages.rejected!.id },
      }).catch(() => undefined);
      expect(authorize).toHaveBeenCalledWith({
        permission: "candidates:move",
        kind: "move",
        applicationId,
      });
    });

    it("routes a rejected destination through reject (reason other, no email by default) when asked to", async () => {
      const { applicationId } = await newApplication(fx.stages.screening!.id);
      const authorize = vi.fn(async () => undefined);
      await transitionApplications({
        workspaceId: fx.workspaceId,
        actor: { userId: fx.userId, authorize },
        applicationIds: [applicationId],
        transition: {
          kind: "move",
          toStageId: fx.stages.rejected!.id,
          terminalDestination: "route",
          rejection: { reasonCode: "other", sendEmail: false },
        },
      });
      expect(authorize).toHaveBeenCalledWith(
        expect.objectContaining({ permission: "candidates:reject", kind: "reject" }),
      );
      const row = await app(applicationId);
      expect(row).toMatchObject({ status: "rejected", rejectionReasonCode: "other", rejectedById: fx.userId });
      expect(row.rejectedAt).not.toBeNull();
      expect(emailsSent()).toEqual([]);
    });

    it("routes a hired destination through hire, which needs the edit permission", async () => {
      const { applicationId } = await newApplication(fx.stages.offer!.id);
      await fx.addAcceptedOffer(applicationId);
      const authorize = vi.fn(async () => undefined);
      await transitionApplications({
        workspaceId: fx.workspaceId,
        actor: { userId: fx.userId, authorize },
        applicationIds: [applicationId],
        transition: { kind: "move", toStageId: fx.stages.hired!.id, terminalDestination: "route" },
      });
      expect(authorize).toHaveBeenCalledWith(
        expect.objectContaining({ permission: "candidates:edit", kind: "hire" }),
      );
      expect((await app(applicationId)).status).toBe("hired");
    });

    it("puts the application at the end of the destination column", async () => {
      const first = await newApplication(fx.stages.interview!.id);
      const second = await newApplication(fx.stages.interview!.id);
      await db.update(applications).set({ pipelineOrder: 7 }).where(eq(applications.id, first.applicationId));
      const mover = await newApplication(fx.stages.screening!.id);

      await transitionApplications({
        workspaceId: fx.workspaceId,
        actor,
        applicationIds: [mover.applicationId],
        transition: { kind: "move", toStageId: fx.stages.interview!.id },
      });

      expect((await app(mover.applicationId)).pipelineOrder).toBeGreaterThan(7);
      expect((await app(second.applicationId)).currentStageId).toBe(fx.stages.interview!.id);
    });

    it("applies an explicit column order from a board drop", async () => {
      const a = await newApplication(fx.stages.interview!.id);
      const b = await newApplication(fx.stages.interview!.id);
      const mover = await newApplication(fx.stages.screening!.id);
      await transitionApplications({
        workspaceId: fx.workspaceId,
        actor,
        applicationIds: [mover.applicationId],
        transition: {
          kind: "move",
          toStageId: fx.stages.interview!.id,
          orderedApplicationIds: [a.applicationId, mover.applicationId, b.applicationId],
        },
      });
      expect((await app(a.applicationId)).pipelineOrder).toBe(1);
      expect((await app(mover.applicationId)).pipelineOrder).toBe(2);
      expect((await app(b.applicationId)).pipelineOrder).toBe(3);
    });

    it("emails on a forward move only, and respects the stage toggle", async () => {
      const forward = await newApplication(fx.stages.applied!.id);
      await transitionApplications({
        workspaceId: fx.workspaceId,
        actor,
        applicationIds: [forward.applicationId],
        transition: { kind: "move", toStageId: fx.stages.interview!.id },
      });
      expect(emailsSent()).toEqual([
        expect.objectContaining({ type: "stage", applicationId: forward.applicationId, stageName: "Interview" }),
      ]);

      mail.sendPipelineEmails.mockClear();
      await transitionApplications({
        workspaceId: fx.workspaceId,
        actor,
        applicationIds: [forward.applicationId],
        transition: { kind: "move", toStageId: fx.stages.screening!.id },
      });
      expect(emailsSent()).toEqual([]);

      await db
        .update(jobStages)
        .set({ emailConfig: { candidateUpdatesEnabled: false } })
        .where(eq(jobStages.id, fx.stages.offer!.id));
      await transitionApplications({
        workspaceId: fx.workspaceId,
        actor,
        applicationIds: [forward.applicationId],
        transition: { kind: "move", toStageId: fx.stages.offer!.id },
      });
      expect(emailsSent()).toEqual([]);
      await db
        .update(jobStages)
        .set({ emailConfig: { candidateUpdatesEnabled: true } })
        .where(eq(jobStages.id, fx.stages.offer!.id));
    });

    it("lets the caller decide: dashboard moves send only when asked, REST/automations keep the stage setting", async () => {
      const move = async (notifyCandidate?: boolean) => {
        mail.sendPipelineEmails.mockClear();
        const { applicationId } = await newApplication(fx.stages.applied!.id);
        await transitionApplications({
          workspaceId: fx.workspaceId,
          actor,
          applicationIds: [applicationId],
          transition: {
            kind: "move",
            toStageId: fx.stages.interview!.id,
            ...(notifyCandidate === undefined ? {} : { notifyCandidate }),
          },
        });
        return emailsSent();
      };
      expect(await move(false)).toEqual([]);
      expect(await move(true)).toEqual([expect.objectContaining({ type: "stage", stageName: "Interview" })]);
      // The API contract is unchanged: no explicit choice, the stage setting decides.
      expect(await move()).toEqual([expect.objectContaining({ type: "stage", stageName: "Interview" })]);
    });

    it("an opt-in still needs the stage toggle", async () => {
      await db
        .update(jobStages)
        .set({ emailConfig: { candidateUpdatesEnabled: false } })
        .where(eq(jobStages.id, fx.stages.offer!.id));
      const { applicationId } = await newApplication(fx.stages.applied!.id);
      await transitionApplications({
        workspaceId: fx.workspaceId,
        actor,
        applicationIds: [applicationId],
        transition: { kind: "move", toStageId: fx.stages.offer!.id, notifyCandidate: true },
      });
      expect(emailsSent()).toEqual([]);
      await db
        .update(jobStages)
        .set({ emailConfig: { candidateUpdatesEnabled: true } })
        .where(eq(jobStages.id, fx.stages.offer!.id));
    });

    it("clears the rejection fields when a move leaves a rejected stage", async () => {
      const { applicationId } = await newApplication(fx.stages.screening!.id);
      await transitionApplications({
        workspaceId: fx.workspaceId,
        actor,
        applicationIds: [applicationId],
        transition: { kind: "reject", rejection: { reasonCode: "other", note: "n", sendEmail: false } },
      });
      mail.sendPipelineEmails.mockClear();

      await transitionApplications({
        workspaceId: fx.workspaceId,
        actor,
        applicationIds: [applicationId],
        transition: { kind: "move", toStageId: fx.stages.interview!.id },
      });

      const row = await app(applicationId);
      expect(row).toMatchObject({
        status: "active",
        rejectionReasonCode: null,
        rejectionNote: null,
        rejectedById: null,
        rejectedAt: null,
      });
      // Leaving a rejection is a reactivation: no "moving forward" email.
      expect(emailsSent()).toEqual([]);
    });

    it("is atomic for a bulk move: one missing application moves nothing", async () => {
      const a = await newApplication(fx.stages.applied!.id);
      await expect(
        transitionApplications({
          workspaceId: fx.workspaceId,
          actor,
          applicationIds: [a.applicationId, "00000000-0000-4000-8000-000000000000"],
          transition: { kind: "move", toStageId: fx.stages.screening!.id },
        }),
      ).rejects.toMatchObject({ code: "notFound" });
      expect((await app(a.applicationId)).currentStageId).toBe(fx.stages.applied!.id);
    });

    it("refuses a stage from another job", async () => {
      const other = await fx.addJob();
      const a = await newApplication(fx.stages.applied!.id);
      await expect(
        transitionApplications({
          workspaceId: fx.workspaceId,
          actor,
          applicationIds: [a.applicationId],
          transition: { kind: "move", toStageId: other.stages.screening!.id },
        }),
      ).rejects.toMatchObject({ code: "invalidStage" });
    });

    it("conflicts when the application left the expected stage (drag from a stale column)", async () => {
      const a = await newApplication(fx.stages.screening!.id);
      await expect(
        transitionApplications({
          workspaceId: fx.workspaceId,
          actor,
          applicationIds: [a.applicationId],
          retryOnConflict: false,
          transition: {
            kind: "move",
            toStageId: fx.stages.interview!.id,
            fromStageId: fx.stages.applied!.id,
          },
        }),
      ).rejects.toBeInstanceOf(ConcurrencyConflictError);
    });
  });

  describe("authorization", () => {
    it("checks every application before writing any, and writes nothing when one is denied", async () => {
      const allowed = await newApplication(fx.stages.applied!.id);
      const blocked = await newApplication(fx.stages.applied!.id);
      const denying: TransitionActor = {
        userId: fx.userId,
        authorize: async ({ applicationId }) => {
          if (applicationId === blocked.applicationId) {
            throw new TransitionError("permissionDenied", "no access");
          }
        },
      };
      await expect(
        transitionApplications({
          workspaceId: fx.workspaceId,
          actor: denying,
          applicationIds: [allowed.applicationId, blocked.applicationId],
          transition: { kind: "move", toStageId: fx.stages.screening!.id },
        }),
      ).rejects.toMatchObject({ code: "permissionDenied" });
      expect((await app(allowed.applicationId)).currentStageId).toBe(fx.stages.applied!.id);
    });
  });

  describe("hire", () => {
    it("hires, withdraws the candidate's other applications and closes their offers, with canonical events", async () => {
      const other = await fx.addJob();
      const hired = await newApplication(fx.stages.offer!.id);
      // A second application of the same candidate, on another job.
      const [siblingRow] = await db
        .insert(applications)
        .values({
          workspaceId: fx.workspaceId,
          candidateId: hired.candidateId,
          jobId: other.jobId,
          currentStageId: other.stages.interview!.id,
        })
        .returning({ id: applications.id });
      await db.insert(offers).values({
        workspaceId: fx.workspaceId,
        applicationId: siblingRow!.id,
        candidateId: hired.candidateId,
        jobId: other.jobId,
        status: "draft",
        title: "Sibling offer",
        createdById: fx.userId,
      });
      const [ownOffer] = await db
        .insert(offers)
        .values({
          workspaceId: fx.workspaceId,
          applicationId: hired.applicationId,
          candidateId: hired.candidateId,
          jobId: fx.jobId,
          status: "draft",
          title: "Own offer",
          createdById: fx.userId,
        })
        .returning({ id: offers.id });

      // The open draft is closed by the hire, so this one goes through the
      // explicit path: no accepted offer, a recorded reason.
      await transitionApplications({
        workspaceId: fx.workspaceId,
        actor,
        applicationIds: [hired.applicationId],
        transition: { kind: "hire", withoutOfferReason: "Accepted verbally, paperwork follows" },
      });

      expect(await app(hired.applicationId)).toMatchObject({
        status: "hired",
        currentStageId: fx.stages.hired!.id,
      });
      const sibling = await app(siblingRow!.id);
      expect(sibling.status).toBe("withdrawn");
      const [stage] = await db.select({ kind: jobStages.kind }).from(jobStages).where(eq(jobStages.id, sibling.currentStageId));
      expect(stage!.kind).toBe("withdrawn");
      const [siblingOffer] = await db.select({ status: offers.status }).from(offers).where(eq(offers.applicationId, siblingRow!.id));
      expect(siblingOffer!.status).toBe("withdrawn");
      const [closedOwn] = await db.select({ status: offers.status }).from(offers).where(eq(offers.id, ownOffer!.id));
      expect(closedOwn!.status).toBe("withdrawn");

      const hiredEvent = webhooks.emitWebhookEvent.mock.calls
        .map((call) => call as unknown as [string, string, Record<string, Record<string, unknown>>])
        .find((call) => call[1] === "application.hired");
      expect(hiredEvent![2].application).toMatchObject({ id: hired.applicationId, jobId: fx.jobId, status: "hired" });
      expect(webhookNames()).toContain("application.status_changed");
      // The sibling's own stage and status events are published too.
      const siblingEvents = webhooks.emitWebhookEvent.mock.calls
        .map((call) => call as unknown as [string, string, Record<string, Record<string, unknown>>])
        .filter((call) => call[2].application?.id === siblingRow!.id)
        .map((call) => call[1]);
      expect(siblingEvents).toEqual([
        "application.stage_changed",
        "application.status_changed",
        "application.withdrawn",
        "offer.withdrawn",
      ]);

      const portal = await db
        .select({ type: candidatePortalNotifications.type })
        .from(candidatePortalNotifications)
        .where(eq(candidatePortalNotifications.candidateId, hired.candidateId));
      expect(portal.map((p) => p.type)).toEqual(["application_hired"]);
    });

    it("refuses a bulk hire naming two applications of one candidate and changes nothing", async () => {
      const other = await fx.addJob();
      const first = await newApplication(fx.stages.offer!.id);
      const [secondRow] = await db
        .insert(applications)
        .values({
          workspaceId: fx.workspaceId,
          candidateId: first.candidateId,
          jobId: other.jobId,
          currentStageId: other.stages.interview!.id,
        })
        .returning({ id: applications.id });

      await expect(
        transitionApplications({
          workspaceId: fx.workspaceId,
          actor,
          applicationIds: [first.applicationId, secondRow!.id],
          transition: { kind: "hire", withoutOfferReason: "Accepted verbally" },
        }),
      ).rejects.toMatchObject({ code: "invalidTransition" });

      expect((await app(first.applicationId)).status).toBe("active");
      expect((await app(secondRow!.id)).status).toBe("active");
      expect(webhookNames()).not.toContain("application.hired");
    });

    it("voids an offer's native envelope when its application is withdrawn", async () => {
      const { applicationId, candidateId } = await newApplication(fx.stages.offer!.id);
      const [offer] = await db
        .insert(offers)
        .values({
          workspaceId: fx.workspaceId,
          applicationId,
          candidateId,
          jobId: fx.jobId,
          status: "sent",
          title: "Native",
          createdById: fx.userId,
          esignSubmissionId: "native:doc",
        })
        .returning({ id: offers.id });
      const [envelope] = await db
        .insert(signatureEnvelopes)
        .values({ workspaceId: fx.workspaceId, provider: "native", providerEnvelopeId: "native:doc", kind: "offer", status: "sent", offerId: offer!.id })
        .returning({ id: signatureEnvelopes.id });
      await db.update(offers).set({ signatureEnvelopeRefId: envelope!.id }).where(eq(offers.id, offer!.id));
      await db.insert(signatureRecipients).values({
        workspaceId: fx.workspaceId,
        envelopeId: envelope!.id,
        providerRecipientId: "native:r1",
        email: "r@example.test",
        name: "R",
        status: "sent",
      });

      await transitionApplications({
        workspaceId: fx.workspaceId,
        actor,
        applicationIds: [applicationId],
        transition: { kind: "withdraw" },
      });

      const [voided] = await db.select().from(signatureEnvelopes).where(eq(signatureEnvelopes.id, envelope!.id));
      expect(voided).toMatchObject({ status: "voided", voidReason: "application_withdrawn" });
      const recipients = await db.select({ status: signatureRecipients.status }).from(signatureRecipients).where(and(eq(signatureRecipients.envelopeId, envelope!.id)));
      expect(recipients.map((r) => r.status)).toEqual(["voided"]);
      expect(esign.archiveSubmissionIdempotent).not.toHaveBeenCalled();
    });
  });

  describe("reactivate", () => {
    it("clears the rejection and stays quiet by default, emailing only when asked", async () => {
      const { applicationId } = await newApplication(fx.stages.interview!.id);
      await transitionApplications({
        workspaceId: fx.workspaceId,
        actor,
        applicationIds: [applicationId],
        transition: { kind: "reject", rejection: { reasonCode: "other", sendEmail: false } },
      });
      mail.sendPipelineEmails.mockClear();

      await transitionApplications({
        workspaceId: fx.workspaceId,
        actor,
        applicationIds: [applicationId],
        transition: { kind: "reactivate", sendEmail: false },
      });
      expect(await app(applicationId)).toMatchObject({
        status: "active",
        currentStageId: fx.stages.interview!.id,
        rejectionReasonCode: null,
        rejectedAt: null,
      });
      expect(emailsSent()).toEqual([]);
      expect(await activityTypes(applicationId)).toContain("application.reactivated");

      await transitionApplications({
        workspaceId: fx.workspaceId,
        actor,
        applicationIds: [applicationId],
        transition: { kind: "reject", rejection: { reasonCode: "other", sendEmail: false } },
      });
      await transitionApplications({
        workspaceId: fx.workspaceId,
        actor,
        applicationIds: [applicationId],
        transition: { kind: "reactivate", sendEmail: true },
      });
      expect(emailsSent()).toEqual([expect.objectContaining({ type: "stage", stageName: "Interview" })]);
    });

    it("cancels a rejection email that is still waiting when the application is reopened", async () => {
      const { applicationId } = await newApplication(fx.stages.interview!.id);
      await transitionApplications({
        workspaceId: fx.workspaceId,
        actor,
        applicationIds: [applicationId],
        transition: { kind: "reject", rejection: { reasonCode: "other", sendEmail: false } },
      });
      const [held] = await db
        .insert(emailOutbox)
        .values({
          workspaceId: fx.workspaceId,
          kind: "pipeline.rejected",
          payload: { applicationId, type: "rejected" },
          dedupeKey: `test:${applicationId}`,
          sendAt: new Date(Date.now() + 3600_000),
        })
        .returning({ id: emailOutbox.id });

      await transitionApplications({
        workspaceId: fx.workspaceId,
        actor,
        applicationIds: [applicationId],
        transition: { kind: "reactivate", sendEmail: false },
      });
      const [row] = await db.select({ status: emailOutbox.status }).from(emailOutbox).where(eq(emailOutbox.id, held!.id));
      expect(row!.status).toBe("cancelled");
    });
  });

  describe("hire gate", () => {
    const hiredEventPayload = () =>
      webhooks.emitWebhookEvent.mock.calls
        .map((call) => call as unknown as [string, string, Record<string, unknown>])
        .find((call) => call[1] === "application.hired")?.[2];

    it("refuses to hire without an accepted offer and changes nothing", async () => {
      const { applicationId } = await newApplication(fx.stages.offer!.id);
      // Open and closed offers do not count: only an accepted one does.
      await db.insert(offers).values({
        workspaceId: fx.workspaceId,
        applicationId,
        candidateId: (await app(applicationId)).candidateId,
        jobId: fx.jobId,
        status: "declined",
        title: "Declined offer",
        createdById: fx.userId,
      });
      await expect(
        transitionApplications({
          workspaceId: fx.workspaceId,
          actor,
          applicationIds: [applicationId],
          transition: { kind: "hire" },
        }),
      ).rejects.toMatchObject({ name: "TransitionError", code: "offerRequired" });
      expect(await app(applicationId)).toMatchObject({ status: "active", currentStageId: fx.stages.offer!.id });
      expect(webhookNames()).toEqual([]);
    });

    it("refuses a blank reason, and a routed move into the hired stage without one", async () => {
      const { applicationId } = await newApplication(fx.stages.applied!.id);
      await expect(
        transitionApplications({
          workspaceId: fx.workspaceId,
          actor,
          applicationIds: [applicationId],
          transition: { kind: "hire", withoutOfferReason: "   " },
        }),
      ).rejects.toMatchObject({ code: "offerRequired" });
      await expect(
        transitionApplications({
          workspaceId: fx.workspaceId,
          actor,
          applicationIds: [applicationId],
          transition: { kind: "move", toStageId: fx.stages.hired!.id, terminalDestination: "route" },
        }),
      ).rejects.toMatchObject({ code: "offerRequired" });
      expect((await app(applicationId)).status).toBe("active");
    });

    it("hires with an accepted offer and records no override", async () => {
      const { applicationId } = await newApplication(fx.stages.offer!.id);
      await fx.addAcceptedOffer(applicationId);
      await transitionApplications({
        workspaceId: fx.workspaceId,
        actor,
        applicationIds: [applicationId],
        transition: { kind: "hire", withoutOfferReason: "ignored when an offer was accepted" },
      });
      expect((await app(applicationId)).status).toBe("hired");
      const [activity] = await db
        .select({ metadata: activityEvents.metadata })
        .from(activityEvents)
        .where(and(eq(activityEvents.entityId, applicationId), eq(activityEvents.type, "application.hired")));
      expect(activity!.metadata).not.toHaveProperty("withoutOffer");
      expect(hiredEventPayload()).not.toHaveProperty("hiredWithoutOffer");
    });

    it("hires without an offer when a reason is given, and records it in history and the event", async () => {
      const { applicationId } = await newApplication(fx.stages.interview!.id);
      await transitionApplications({
        workspaceId: fx.workspaceId,
        actor,
        applicationIds: [applicationId],
        transition: {
          kind: "move",
          toStageId: fx.stages.hired!.id,
          terminalDestination: "route",
          withoutOfferReason: "  Internal transfer, no offer letter  ",
        },
      });
      expect((await app(applicationId)).status).toBe("hired");
      const [activity] = await db
        .select({ actorId: activityEvents.actorId, metadata: activityEvents.metadata })
        .from(activityEvents)
        .where(and(eq(activityEvents.entityId, applicationId), eq(activityEvents.type, "application.hired")));
      expect(activity).toMatchObject({
        actorId: fx.userId,
        metadata: { status: "hired", withoutOffer: { reason: "Internal transfer, no offer letter" } },
      });
      expect(hiredEventPayload()).toMatchObject({
        hiredWithoutOffer: { reason: "Internal transfer, no offer letter" },
      });
    });

    it("hires a bulk selection only when every application qualifies", async () => {
      const qualified = await newApplication(fx.stages.offer!.id);
      await fx.addAcceptedOffer(qualified.applicationId);
      const unqualified = await newApplication(fx.stages.offer!.id);
      await expect(
        transitionApplications({
          workspaceId: fx.workspaceId,
          actor,
          applicationIds: [qualified.applicationId, unqualified.applicationId],
          transition: { kind: "hire" },
        }),
      ).rejects.toMatchObject({ code: "offerRequired" });
      // All-or-nothing: the qualified one was not hired either.
      expect((await app(qualified.applicationId)).status).toBe("active");
      expect((await app(unqualified.applicationId)).status).toBe("active");
    });
  });

  describe("job auto-close", () => {
    it("closes the job in the same transaction when a hire fills its last opening", async () => {
      const job = await fx.addJob();
      await db.update(jobs).set({ status: "open", openings: 1 }).where(eq(jobs.id, job.jobId));
      const { applicationId } = await fx.addApplication({ stageId: job.stages.offer!.id, jobId: job.jobId });
      await fx.addAcceptedOffer(applicationId);
      await transitionApplications({
        workspaceId: fx.workspaceId,
        actor,
        applicationIds: [applicationId],
        transition: { kind: "hire" },
      });
      const [closed] = await db.select({ status: jobs.status, reason: jobs.closedReason }).from(jobs).where(eq(jobs.id, job.jobId));
      expect(closed).toMatchObject({ status: "closed", reason: "filled" });
      expect(webhookNames()).toContain("job.closed");
    });
  });
});
