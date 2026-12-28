import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { candidates, db, interviews, member, notifications, user, workspaceSettings } from "@harly/db";

import { createInterviewFixture, type InterviewFixture } from "@/features/interviews/test-fixture";
import { notifyUnavailableInterviewers } from "@/features/scheduling/unavailable-interviewers";
import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

vi.mock("@/server/events/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/events/emit")>()),
  emitRealtimeInvalidation: vi.fn(async () => undefined),
}));

import { notify } from "./notify";

describe.skipIf(!runPipelineIntegration)("stored notices in a workspace that reviews without names (database)", () => {
  let fx: InterviewFixture;
  const tag = randomUUID().slice(0, 6);
  const gone = `gone-${tag}`;

  beforeAll(async () => {
    fx = await createInterviewFixture();
    await db.update(candidates).set({ firstName: "Zelda", lastName: "Quill" }).where(eq(candidates.id, fx.candidateId));
    await db
      .insert(workspaceSettings)
      .values({ organizationId: fx.workspaceId, aiResumeAnonymization: true })
      .onConflictDoUpdate({ target: workspaceSettings.organizationId, set: { aiResumeAnonymization: true } });
    await db.insert(user).values({ id: gone, name: "Gone", email: `${gone}@example.test`, createdAt: new Date(), updatedAt: new Date() });
  });
  afterAll(async () => {
    await fx.cleanup();
    await db.delete(user).where(eq(user.id, gone));
  });

  const stored = () =>
    db.select().from(notifications).where(eq(notifications.workspaceId, fx.workspaceId));

  it("holds no name, whoever writes the notice", async () => {
    await db.insert(interviews).values({
      workspaceId: fx.workspaceId,
      applicationId: fx.applicationId,
      candidateId: fx.candidateId,
      jobId: fx.jobId,
      interviewerId: gone,
      scheduledAt: new Date(Date.now() + 86_400_000),
      status: "scheduled",
    });
    expect(await notifyUnavailableInterviewers({ only: { workspaceId: fx.workspaceId } })).toBe(1);
    // A producer that does not ask the setting itself.
    await notify({
      workspaceId: fx.workspaceId,
      actorUserId: null,
      surface: "system",
      event: { kind: "team", type: "interview.update", applicationId: fx.applicationId },
      dedupeKey: `names-${tag}`,
      notificationType: "interview.effects_failed",
      copy: { key: "interviewSyncFailed", values: { candidateName: "Zelda Quill", job: "Engineer" } },
      body: "Zelda Quill could not be reached.",
    });
    const rows = await stored();
    expect(rows.length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(rows)).not.toMatch(/Zelda|Quill/);
    expect(await db.$count(member, eq(member.userId, gone))).toBe(0);
  });
});
