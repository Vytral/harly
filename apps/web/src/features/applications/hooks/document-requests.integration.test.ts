/** Withdrawing closes what the application still asks its candidate for (database). */
import { and, eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  activityEvents,
  candidatePortalNotifications,
  db,
  documentRequestPackages,
  documentRequests,
  workspaceSettings,
} from "@harly/db";

import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);

import { withdrawOwnApplication } from "@/features/portal/withdraw";

describe.skipIf(!runPipelineIntegration)("document requests of a withdrawn application (database)", { timeout: 60_000 }, () => {
  const fixtures: PipelineFixture[] = [];
  let fixture: PipelineFixture;

  beforeEach(async () => {
    fixture = await createPipelineFixture();
    fixtures.push(fixture);
    await db.insert(workspaceSettings).values({ organizationId: fixture.workspaceId, candidateWithdrawEnabled: true });
  });
  afterAll(async () => {
    for (const each of fixtures) await each.cleanup();
  });

  async function asking(statuses: Array<"pending" | "submitted" | "declined" | "accepted">) {
    const who = await fixture.addApplication({ stageId: fixture.stages.applied!.id });
    const [pack] = await db
      .insert(documentRequestPackages)
      .values({ workspaceId: fixture.workspaceId, applicationId: who.applicationId, candidateId: who.candidateId, requestedById: fixture.userId })
      .returning({ id: documentRequestPackages.id });
    for (const status of statuses) {
      await db.insert(documentRequests).values({
        workspaceId: fixture.workspaceId,
        applicationId: who.applicationId,
        candidateId: who.candidateId,
        packageId: pack!.id,
        requestedById: fixture.userId,
        title: `Synthetic ${status}`,
        status,
      });
    }
    return { ...who, packageId: pack!.id };
  }

  const statusesOf = async (applicationId: string) =>
    Object.fromEntries(
      (await db.select().from(documentRequests).where(eq(documentRequests.applicationId, applicationId))).map((row) => [
        row.title.replace("Synthetic ", ""),
        row.status,
      ]),
    );

  it("closes what waits on the candidate, with the history and notice of a manual close", async () => {
    const mine = await asking(["pending", "submitted", "declined", "accepted"]);
    const other = await asking(["pending"]);

    const result = await withdrawOwnApplication(
      { workspaceId: fixture.workspaceId, candidateId: mine.candidateId },
      { applicationId: mine.applicationId, reasonCode: null, note: "" },
    );
    expect(result).toEqual({ ok: true });

    expect(await statusesOf(mine.applicationId)).toEqual({
      pending: "cancelled",
      submitted: "submitted",
      declined: "waived",
      accepted: "accepted",
    });
    expect(await statusesOf(other.applicationId)).toEqual({ pending: "pending" });

    const history = await db.select().from(activityEvents).where(eq(activityEvents.entityId, mine.candidateId));
    expect(history.map((row) => row.type).filter((type) => type.startsWith("document.")).sort()).toEqual([
      "document.request_cancelled",
      "document.request_waived",
    ]);
    const notices = await db
      .select()
      .from(candidatePortalNotifications)
      .where(
        and(
          eq(candidatePortalNotifications.candidateId, mine.candidateId),
          eq(candidatePortalNotifications.type, "document_cancelled"),
        ),
      );
    expect(notices).toHaveLength(1);
  });

  it("leaves them open when the application is rejected", async () => {
    const mine = await asking(["pending"]);
    const { transitionApplications } = await import("@/features/applications/transitions");
    const { allowAllActor } = await import("@/test-support/transition-actor");
    await transitionApplications({
      workspaceId: fixture.workspaceId,
      applicationIds: [mine.applicationId],
      actor: allowAllActor(fixture.userId),
      transition: { kind: "reject", rejection: { reasonCode: "other", templateId: null, sendEmail: false, emailDelayHours: 0 } },
    });
    expect(await statusesOf(mine.applicationId)).toEqual({ pending: "pending" });
  });
});
