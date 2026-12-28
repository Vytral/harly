import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { candidates, db, interviews, interviewSyncs } from "@harly/db";

import { connectCalendars, fakeCalendars } from "@/test-support/fake-calendars";
import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/i18n/server", () => ({ getTranslations: async () => (key: string) => key }));

import { permanentlyDeleteCandidate } from "./data";

describe.skipIf(!runPipelineIntegration)("deleting for good a candidate with an unconfirmed Outlook event (database)", () => {
  const fake = fakeCalendars();
  let fx: PipelineFixture;

  beforeEach(async () => {
    fake.install();
    fake.reset();
    fx = await createPipelineFixture();
    await connectCalendars(fx.workspaceId, { outlook: true, writeOutlook: true });
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await fx.cleanup();
  });

  /** An interview whose create reached Outlook and never answered. */
  async function person() {
    const { applicationId, candidateId } = await fx.addApplication({ stageId: fx.stages.interview!.id });
    const [interview] = await db
      .insert(interviews)
      .values({
        workspaceId: fx.workspaceId,
        applicationId,
        candidateId,
        jobId: fx.jobId,
        status: "completed",
        scheduledAt: new Date(Date.now() - 86_400_000),
      })
      .returning();
    await db.insert(interviewSyncs).values({
      workspaceId: fx.workspaceId,
      interviewId: interview!.id,
      provider: "outlook_calendar",
      operation: "upsert",
      status: "failed",
    });
    fake.outlook.set("AAMk-lost", {
      id: "AAMk-lost",
      start: interview!.scheduledAt,
      end: interview!.scheduledAt,
      body: {},
      interviewId: interview!.id,
    });
    await db.update(candidates).set({ deletedAt: new Date() }).where(eq(candidates.id, candidateId));
    return candidateId;
  }
  const remove = (id: string) => permanentlyDeleteCandidate(id, "system", fx.workspaceId);
  const there = async (id: string) => (await db.select().from(candidates).where(eq(candidates.id, id))).length;

  it("keeps the person while Outlook cannot be looked at, then removes the event with them", async () => {
    const candidateId = await person();
    fake.state.failLookups = true;
    expect(await remove(candidateId)).toEqual({ ok: false, error: "cancelInterviewFailed" });
    expect(await there(candidateId)).toBe(1);
    fake.state.failLookups = false;
    expect(await remove(candidateId)).toMatchObject({ ok: true });
    expect(await there(candidateId)).toBe(0);
    expect(fake.outlook.size).toBe(0);
  });
});
