import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";

import {
  activityEvents,
  applicationStageHistory,
  applications,
  candidatePortalNotifications,
  candidates,
  db,
  emailOutbox,
  offers,
} from "@harly/db";

import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";
import { allowAllActor } from "@/test-support/transition-actor";

vi.mock("@/server/webhooks/emit", () => ({ emitWebhookEvent: vi.fn(async () => undefined) }));
vi.mock("@/server/events/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/events/emit")>()),
  publishPersistedDomainEvents: vi.fn(async () => undefined),
}));

import { createApplicationInTx } from "@/features/applications/create-application";
import { transitionApplications, type ApplicationTransition } from "@/features/applications/transitions";
import type { ApplicationFormValues } from "@/lib/validations/applications";
import { cancelDelivery } from "@/features/email-outbox/service";
import { archiveStage, createStage, updateStage } from "@/features/pipeline/stage-lifecycle";
import { getAdvancedHiringAnalytics } from "@/features/reports/advanced";
import { getJobFunnel, getWorkspaceFunnel } from "@/features/reports/canonical";
import { stageHistoryForApplication } from "@/lib/mcp/tools/candidates/queries";
import { buildCandidateDataExport } from "@/features/privacy/candidate-export";
import { listPortalApplications } from "./applications-data";
import { getCandidatePortalUnreadNotificationCount } from "./notification-data";

const DAY = 24 * 60 * 60 * 1000;

describe.skipIf(!runPipelineIntegration)("a held rejection in the candidate portal (database)", () => {
  let fx: PipelineFixture;

  beforeAll(async () => {
    fx = await createPipelineFixture();
  });
  afterAll(async () => {
    await fx?.cleanup();
  });

  type Target = { applicationId: string; candidateId: string };

  const transition = (applicationId: string, change: ApplicationTransition) =>
    transitionApplications({
      workspaceId: fx.workspaceId,
      actor: allowAllActor(fx.userId),
      applicationIds: [applicationId],
      transition: change,
    });

  /** In screening for three days, then rejected today. */
  async function rejected(rejection: { sendEmail: boolean; emailDelayHours?: 0 | 24 }): Promise<Target> {
    const target = await fx.addApplication({ stageId: fx.stages.screening!.id });
    await db
      .update(applications)
      .set({ appliedAt: new Date(Date.now() - 4 * DAY), updatedAt: new Date(Date.now() - 3 * DAY) })
      .where(eq(applications.id, target.applicationId));
    await db
      .update(applicationStageHistory)
      .set({ createdAt: new Date(Date.now() - 3 * DAY) })
      .where(eq(applicationStageHistory.applicationId, target.applicationId));
    await transition(target.applicationId, {
      kind: "reject",
      rejection: { reasonCode: "other", templateId: null, ...rejection },
    });
    // Recruiters see the decision at once, held or not.
    const [stored] = await db.select().from(applications).where(eq(applications.id, target.applicationId));
    expect(stored).toMatchObject({ status: "rejected", currentStageId: fx.stages.rejected!.id });
    return target;
  }

  /** Everything the candidate can read about the application. */
  async function portal(target: Target) {
    const scope = { workspaceId: fx.workspaceId, candidateId: target.candidateId };
    const [listed] = await listPortalApplications({ ...scope, withStages: true });
    const exported = (await buildCandidateDataExport(scope))!.applications as Array<{ status: string; updatedAt: Date }>;
    return {
      status: listed!.status,
      exported: exported[0]!.status,
      stage: listed!.currentStageId,
      updatedAt: listed!.updatedAt,
      notifications: await getCandidatePortalUnreadNotificationCount(scope),
    };
  }

  const outboxRow = async (target: Target) =>
    (
      await db
        .select()
        .from(emailOutbox)
        .where(and(eq(emailOutbox.kind, "pipeline.rejected"), sql`${emailOutbox.payload}->>'applicationId' = ${target.applicationId}`))
    )[0]!;

  /** Move the due time into the past, and what happened to the email so far to before it. */
  async function letTheDelayPass(target: Target) {
    const due = new Date(Date.now() - 60_000);
    await db
      .update(emailOutbox)
      .set({ updatedAt: new Date(due.getTime() - 60_000) })
      .where(eq(emailOutbox.id, (await outboxRow(target)).id));
    await db
      .update(activityEvents)
      .set({ metadata: sql`${activityEvents.metadata} || jsonb_build_object('candidateNoticeAt', ${due.toISOString()}::text)` })
      .where(and(eq(activityEvents.entityId, target.applicationId), eq(activityEvents.type, "application.rejected")));
    await db
      .update(candidatePortalNotifications)
      .set({ createdAt: due })
      .where(eq(candidatePortalNotifications.candidateId, target.candidateId));
  }

  const hidden = () => ({ status: "active", exported: "active", stage: fx.stages.screening!.id, notifications: 0 });
  const shown = { status: "rejected", exported: "rejected", notifications: 1 };

  it("shows a rejection at once when nothing holds it back", async () => {
    expect(await portal(await rejected({ sendEmail: false }))).toMatchObject(shown);
    expect(await portal(await rejected({ sendEmail: true, emailDelayHours: 0 }))).toMatchObject(shown);
  });

  it("keeps the application as it was until the email is due", async () => {
    const target = await rejected({ sendEmail: true, emailDelayHours: 24 });
    expect((await outboxRow(target)).sendAt!.getTime()).toBeGreaterThan(Date.now() + DAY - 60_000);
    const before = await portal(target);
    expect(before).toMatchObject(hidden());
    // "Last update" does not give away that something happened today.
    expect(before.updatedAt.getTime()).toBeLessThan(Date.now() - 2 * DAY);

    await letTheDelayPass(target);
    expect(await portal(target)).toMatchObject(shown);
  });

  it("shows the rejection as soon as the email was sent", async () => {
    const target = await rejected({ sendEmail: true, emailDelayHours: 24 });
    const sentAt = new Date();
    await db.update(emailOutbox).set({ status: "sent", sentAt }).where(eq(emailOutbox.id, (await outboxRow(target)).id));
    expect(await portal(target)).toMatchObject({ status: "rejected", updatedAt: sentAt });
  });

  it("shows nothing when the email was cancelled in time, even after its time", async () => {
    const target = await rejected({ sendEmail: true, emailDelayHours: 24 });
    const { id } = await outboxRow(target);
    expect(await cancelDelivery({ workspaceId: fx.workspaceId, id })).toMatchObject({ ok: true });
    await letTheDelayPass(target);
    expect(await portal(target)).toMatchObject(hidden());
  });

  it("does not hide a rejection again when its failed email is cancelled later", async () => {
    const target = await rejected({ sendEmail: true, emailDelayHours: 24 });
    const { id } = await outboxRow(target);
    await db.update(emailOutbox).set({ status: "failed" }).where(eq(emailOutbox.id, id));
    await letTheDelayPass(target);
    expect(await portal(target)).toMatchObject(shown);
    expect(await cancelDelivery({ workspaceId: fx.workspaceId, id })).toEqual({ ok: true });
    expect(await portal(target)).toMatchObject(shown);
  });

  it("refuses to delay the email when a sent offer would vanish first", async () => {
    const target = await fx.addApplication({ stageId: fx.stages.offer!.id });
    const [offer] = await db
      .insert(offers)
      .values({ workspaceId: fx.workspaceId, ...target, jobId: fx.jobId, title: "Engineer", status: "sent", createdById: fx.userId })
      .returning();
    const reject = (emailDelayHours: 0 | 24) =>
      transition(target.applicationId, {
        kind: "reject",
        rejection: { reasonCode: "other", templateId: null, sendEmail: true, emailDelayHours },
      });

    await expect(reject(24)).rejects.toMatchObject({ code: "delayWithSentOffer" });
    expect((await db.select().from(offers).where(eq(offers.id, offer!.id)))[0]!.status).toBe("sent");
    expect((await portal(target)).status).toBe("active");

    await reject(0);
    expect((await db.select().from(offers).where(eq(offers.id, offer!.id)))[0]!.status).toBe("withdrawn");
  });

  it("answers a second application as if the first were live", async () => {
    const target = await rejected({ sendEmail: true, emailDelayHours: 24 });
    const { email } = (await db.select().from(candidates).where(eq(candidates.id, target.candidateId)))[0]!;
    const again = () =>
      db.transaction((tx) =>
        createApplicationInTx(tx, {
          workspaceId: fx.workspaceId,
          jobId: fx.jobId,
          channel: "public_form",
          candidate: {
            kind: "profile",
            values: { firstName: "Ada", lastName: "Again", email, educationEntries: [], experienceEntries: [] } as unknown as ApplicationFormValues,
          },
        }),
      );
    expect(await again()).toMatchObject({ ok: false, code: "alreadyApplied" });
    await letTheDelayPass(target);
    expect(await again()).not.toMatchObject({ code: "alreadyApplied" });
  });

  it("counts somebody still shown a stage as in it, so archiving it moves what they see", async () => {
    const extra = await createStage({
      workspaceId: fx.workspaceId,
      jobId: fx.jobId,
      actorUserId: fx.userId,
      name: "Case study",
      kind: "custom",
    });
    const target = await fx.addApplication({ stageId: extra.id });
    await transition(target.applicationId, {
      kind: "reject",
      rejection: { reasonCode: "other", templateId: null, sendEmail: true, emailDelayHours: 24 },
    });
    const scope = { workspaceId: fx.workspaceId, jobId: fx.jobId, actorUserId: fx.userId };

    // Nobody is in the stage, yet the candidate is still shown it.
    await expect(updateStage({ ...scope, stageId: extra.id, patch: { kind: "hired" } })).rejects.toThrow(/holds 1 application/);
    await expect(archiveStage({ ...scope, stageId: extra.id })).rejects.toThrow(/holds 1 application/);
    await archiveStage({ ...scope, stageId: extra.id, mergeIntoStageId: fx.stages.screening!.id });

    expect((await portal(target)).stage).toBe(fx.stages.screening!.id);
  });

  it("does not count a merge of the step it shows as a move the recruiter's figures made", async () => {
    const extra = await createStage({
      workspaceId: fx.workspaceId,
      jobId: fx.jobId,
      actorUserId: fx.userId,
      name: "Take-home",
      kind: "custom",
    });
    const target = await fx.addApplication({ stageId: extra.id });
    await transition(target.applicationId, {
      kind: "reject",
      rejection: { reasonCode: "other", templateId: null, sendEmail: true, emailDelayHours: 24 },
    });
    const figures = async () => {
      const window = { from: new Date(0), to: new Date(Date.now() + DAY), timeZone: "UTC", days: null };
      const scope = { workspaceId: fx.workspaceId, window };
      const funnel = await getJobFunnel({ ...scope, jobId: fx.jobId });
      const overall = await getWorkspaceFunnel(scope);
      const { stageSla } = await getAdvancedHiringAnalytics({
        ...scope,
        actor: { scope: { jobAccess: "all", departments: [], regions: [] } },
      });
      return {
        offer: funnel.stages.find((stage) => stage.stageId === fx.stages.offer!.id)!.reached,
        offerKind: overall.stages.find((stage) => stage.kind === "offer")!.reached,
        timeInStage: stageSla.filter((row) => row.kind === "offer" || row.kind === "rejected"),
        history: (await stageHistoryForApplication(fx.workspaceId, target.applicationId)).length,
      };
    };
    const before = await figures();

    await archiveStage({
      workspaceId: fx.workspaceId,
      jobId: fx.jobId,
      actorUserId: fx.userId,
      stageId: extra.id,
      mergeIntoStageId: fx.stages.offer!.id,
    });

    expect(await figures()).toEqual(before);
    // The candidate still follows the merge.
    expect((await portal(target)).stage).toBe(fx.stages.offer!.id);
    // Undone, it really is in the merge target, and counts there from then on.
    await transition(target.applicationId, { kind: "reactivate", sendEmail: false });
    expect((await figures()).offer).toBe(before.offer + 1);
  });

  it("goes back to the stage it was in, even without an entry for it", async () => {
    const target = await fx.addApplication({ stageId: fx.stages.interview!.id });
    await db.delete(applicationStageHistory).where(eq(applicationStageHistory.applicationId, target.applicationId));
    await transition(target.applicationId, {
      kind: "reject",
      rejection: { reasonCode: "other", templateId: null, sendEmail: true, emailDelayHours: 24 },
    });
    await transition(target.applicationId, { kind: "reactivate", sendEmail: false });
    expect((await portal(target)).stage).toBe(fx.stages.interview!.id);
  });

  it("leaves no trace of a rejection undone in time", async () => {
    const target = await rejected({ sendEmail: true, emailDelayHours: 24 });
    await transition(target.applicationId, { kind: "reactivate", sendEmail: false });
    await letTheDelayPass(target);
    expect(await portal(target)).toMatchObject({ status: "active", exported: "active", notifications: 0 });
    expect(
      await db.select().from(candidatePortalNotifications).where(eq(candidatePortalNotifications.candidateId, target.candidateId)),
    ).toEqual([]);

    // A later rejection follows its own email, not the cancelled one.
    await transition(target.applicationId, { kind: "reject", rejection: { reasonCode: "other", sendEmail: false } });
    expect(await portal(target)).toMatchObject(shown);
  });
});
