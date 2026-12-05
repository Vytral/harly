import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";

import { db, interviews, notifications } from "@harly/db";

import { addMember, removeUsers } from "@/test-support/member-fixture";
import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

const session = vi.hoisted(() => ({ workspaceId: "", candidateId: "" }));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ value: "portal-token" }) }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/i18n/server", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/lib/portal-auth", () => ({
  PORTAL_SESSION_COOKIE: "portal",
  resolvePortalSession: async () => ({ ...session }),
}));

import { requestInterviewRescheduleAction } from "./interview-actions";

describe.skipIf(!runPipelineIntegration)("portal reschedule requests (database)", () => {
  let fx: PipelineFixture;
  let interviewId: string;
  let interviewer: string;

  const notificationCount = async () =>
    (
      await db
        .select({ id: notifications.id })
        .from(notifications)
        .where(and(eq(notifications.workspaceId, fx.workspaceId), eq(notifications.userId, interviewer)))
    ).length;

  beforeAll(async () => {
    fx = await createPipelineFixture();
    const { applicationId, candidateId } = await fx.addApplication({ stageId: fx.stages.applied!.id });
    interviewer = await addMember(fx.workspaceId, "admin", "interviewer");
    const [row] = await db
      .insert(interviews)
      .values({
        workspaceId: fx.workspaceId,
        applicationId,
        jobId: fx.jobId,
        candidateId,
        interviewerId: interviewer,
        scheduledAt: new Date(Date.now() + 2 * 86_400_000),
      })
      .returning({ id: interviews.id });
    interviewId = row!.id;
    session.workspaceId = fx.workspaceId;
    session.candidateId = candidateId;
  });

  afterAll(async () => {
    await fx?.cleanup();
    await removeUsers([interviewer]);
  });

  it("notifies the team once, however often the candidate asks in a short time", async () => {
    expect(await requestInterviewRescheduleAction({ interviewId, note: "Sorry, a clash" })).toEqual({ ok: true });
    expect(await notificationCount()).toBe(1);

    expect(await requestInterviewRescheduleAction({ interviewId, note: "Sorry, a clash at 3pm" })).toEqual({ ok: true });
    expect(await requestInterviewRescheduleAction({ interviewId, note: "Still a clash" })).toEqual({ ok: true });
    expect(await notificationCount()).toBe(1);

    const [row] = await db.select().from(interviews).where(eq(interviews.id, interviewId));
    expect(row?.rescheduleRequestNote).toBe("Still a clash");
  });
});
