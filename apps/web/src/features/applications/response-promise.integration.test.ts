/** The response time in the confirmation email (database). */
import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { applications, candidates, db, jobStages, workspaceSettings } from "@harly/db";
import { renderEmailText } from "@harly/emails";

import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";

const state = vi.hoisted(() => ({ mail: [] as Array<{ react: never }> }));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
vi.mock("@/lib/email", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/email")>()),
  sendWorkspaceEmail: async (_workspaceId: string, options: { react: never }) => {
    state.mail.push(options);
    return { messageId: `<${randomUUID()}@example.test>`, from: "jobs@example.test", text: "" };
  },
}));

import { promisedResponseDays } from "./response-promise";

describe.skipIf(!runPipelineIntegration)("response promise (database)", { timeout: 60_000 }, () => {
  const fixtures: PipelineFixture[] = [];
  let fixture: PipelineFixture;

  beforeEach(async () => {
    state.mail.length = 0;
    fixture = await createPipelineFixture();
    fixtures.push(fixture);
  });
  afterAll(async () => {
    for (const each of fixtures) await each.cleanup();
  });

  const settings = (values: Partial<typeof workspaceSettings.$inferInsert>) =>
    db
      .insert(workspaceSettings)
      .values({ organizationId: fixture.workspaceId, ...values })
      .onConflictDoUpdate({ target: workspaceSettings.organizationId, set: values });
  const firstStage = (candidateResponseDays: number | null) =>
    db.update(jobStages).set({ candidateResponseDays }).where(eq(jobStages.id, fixture.stages.applied!.id));
  const promised = () => promisedResponseDays(fixture.workspaceId, fixture.jobId);

  async function confirmation() {
    const { applicationId, candidateId } = await fixture.addApplication({ stageId: fixture.stages.applied!.id });
    const [{ email }] = await db.select({ email: candidates.email }).from(candidates).where(eq(candidates.id, candidateId));
    const { enqueueEmailOutbox, processEmailOutbox } = await import("@/lib/email/outbox-processor");
    const id = await enqueueEmailOutbox(
      fixture.workspaceId,
      "application.received.candidate",
      { candidateEmail: email, applicationId, jobTitle: "Engineer", workspaceName: "Northwind" },
      `promise-${applicationId}`,
    );
    await processEmailOutbox({ workspaceId: fixture.workspaceId, ids: [id!] });
    return renderEmailText(state.mail.at(-1)!.react);
  }

  it("promises nothing until the company sets a time", async () => {
    await settings({ candidateResponseDays: null });
    expect(await promised()).toBeNull();
    expect(await confirmation()).not.toContain("usually replies within");
  });

  it("takes the first stage's time, else the workspace's, and follows the portal's status switch", async () => {
    await settings({ candidateResponseDays: 10 });
    expect(await confirmation()).toMatch(/Northwind usually replies within 10 days\./);
    await firstStage(1);
    expect(await confirmation()).toMatch(/within 1 day\./);
    await settings({ portalShowApplicationStatus: false });
    expect(await promised()).toBeNull();
    expect(await confirmation()).not.toContain("usually replies within");
    // Other applications in the job do not change it.
    await settings({ portalShowApplicationStatus: true });
    await db.update(applications).set({ currentStageId: fixture.stages.screening!.id }).where(eq(applications.jobId, fixture.jobId));
    expect(await promised()).toBe(1);
  });
});
