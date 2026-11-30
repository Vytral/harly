import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";

import {
  applications,
  candidateNotes,
  customRoles,
  db,
  emailOutbox,
  interviews,
  jobHiringTeam,
  member,
  offers,
  user,
} from "@harly/db";

import {
  RECRUITER_PERMISSIONS,
  createAuthorizationFixture,
  type AuthorizationFixture,
} from "@/test-support/authorization-fixture";
import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

import { createRegistryActionAdapter } from "./runtime/worker";

/**
 * The automation runtime refuses every action on a record outside the workflow
 * creator's role scope, whatever the handler: the check lives in the adapter
 * (v2) and the engine (v1), not in each handler.
 */
describe.skipIf(!runPipelineIntegration)("automation runtime enforces the creator's role scope", () => {
  let fx: AuthorizationFixture;
  const tag = randomUUID().slice(0, 8);
  const roleKey = `central-${tag}`;
  const creatorId = `central-user-${tag}`;
  let appOutside: string;
  let appInside: string;
  let candidateOutside: string;
  let candidateInside: string;
  let offerOutside: string;

  function run(actionType: string, input: Record<string, unknown>, application: string, job: string, candidate: string, extra: Record<string, unknown> = {}) {
    return createRegistryActionAdapter(db).execute({
      workspaceId: fx.workspaceId,
      runId: randomUUID(),
      workflowId: randomUUID(),
      actorUserId: creatorId,
      triggerEvent: "application.created",
      triggerPayload: { application: { id: application, jobId: job, candidateId: candidate }, ...extra },
      node: { type: "action", actionType, toolVersion: 1 } as never,
      input,
      effectKey: `effect-${randomUUID()}`,
      signal: new AbortController().signal,
    });
  }

  beforeAll(async () => {
    fx = await createAuthorizationFixture();
    await db.insert(customRoles).values({
      workspaceId: fx.workspaceId,
      key: roleKey,
      name: "Central",
      permissions: [
        ...RECRUITER_PERMISSIONS,
        "collab:write",
        "interviews:manage",
        "offers:manage",
        "candidates:edit",
        "candidates:move",
      ],
      scope: { jobAccess: "assigned", departments: [], regions: [] },
    });
    const now = new Date();
    await db.insert(user).values({
      id: creatorId,
      name: `Creator ${tag}`,
      email: `${creatorId}@example.test`,
      createdAt: now,
      updatedAt: now,
    });
    await db.insert(member).values({
      id: `m-central-${tag}`,
      organizationId: fx.workspaceId,
      userId: creatorId,
      role: roleKey,
      createdAt: now,
      updatedAt: now,
    });
    await db.insert(jobHiringTeam).values({
      workspaceId: fx.workspaceId,
      jobId: fx.jobA,
      userId: creatorId,
      role: "recruiter",
    });
    const [outside] = await db
      .select({ id: applications.id, candidateId: applications.candidateId })
      .from(applications)
      .where(eq(applications.candidateId, fx.candidateB));
    appOutside = outside!.id;
    candidateOutside = outside!.candidateId;
    const [inside] = await db
      .select({ id: applications.id, candidateId: applications.candidateId })
      .from(applications)
      .where(eq(applications.candidateId, fx.candidateA));
    appInside = inside!.id;
    candidateInside = inside!.candidateId;
    [{ id: offerOutside }] = await db
      .insert(offers)
      .values({
        workspaceId: fx.workspaceId,
        applicationId: appOutside,
        candidateId: candidateOutside,
        jobId: fx.jobB,
        title: "Offer",
        createdById: creatorId,
      })
      .returning({ id: offers.id });
  });

  afterAll(async () => {
    if (fx) {
      await fx.cleanup();
      await db.delete(user).where(eq(user.id, creatorId));
    }
  });

  const denied = { status: "failed", code: "ACTOR_NOT_AUTHORIZED" };

  it("refuses add_note on an out-of-scope candidate", async () => {
    const outcome = await run("add_note", { body: "private note" }, appOutside, fx.jobB, candidateOutside);
    expect(outcome).toMatchObject(denied);
    expect(await db.select().from(candidateNotes).where(eq(candidateNotes.candidateId, candidateOutside))).toHaveLength(0);
  });

  it("refuses create_offer on an out-of-scope application", async () => {
    const before = await db.select().from(offers).where(eq(offers.applicationId, appOutside));
    const outcome = await run("create_offer", { title: "Offer" }, appOutside, fx.jobB, candidateOutside);
    expect(outcome).toMatchObject(denied);
    expect(await db.select().from(offers).where(eq(offers.applicationId, appOutside))).toHaveLength(before.length);
  });

  it("refuses send_offer on an out-of-scope offer", async () => {
    const outcome = await run("send_offer", { offerId: offerOutside }, appInside, fx.jobA, candidateInside);
    expect(outcome).toMatchObject(denied);
    const [row] = await db.select({ status: offers.status }).from(offers).where(eq(offers.id, offerOutside));
    expect(row?.status).toBe("draft");
  });

  it("refuses schedule_interview on an out-of-scope application", async () => {
    const outcome = await run(
      "schedule_interview",
      { type: "screening", mode: "onsite", scheduledAt: new Date(Date.now() + 86_400_000).toISOString() },
      appOutside,
      fx.jobB,
      candidateOutside,
    );
    expect(outcome).toMatchObject(denied);
    expect(await db.select().from(interviews).where(eq(interviews.applicationId, appOutside))).toHaveLength(0);
  });

  it("refuses send_email to an out-of-scope candidate, including an explicit address", async () => {
    const outcome = await run(
      "send_email",
      { subject: "Hello", body: "Hi", toEmail: "someone@example.test" },
      appOutside,
      fx.jobB,
      candidateOutside,
    );
    expect(outcome).toMatchObject(denied);
    expect(await db.select().from(emailOutbox).where(eq(emailOutbox.workspaceId, fx.workspaceId))).toHaveLength(0);
  });

  it("refuses an explicit override that points at an out-of-scope candidate", async () => {
    const outcome = await run("add_note", { body: "x", candidateId: candidateOutside }, appInside, fx.jobA, candidateInside);
    expect(outcome).toMatchObject(denied);
  });

  it("still lets the same creator act inside their scope", async () => {
    const outcome = await run("add_note", { body: "visible note" }, appInside, fx.jobA, candidateInside);
    expect(outcome.status).toBe("succeeded");
  });
});
