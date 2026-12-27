/**
 * What a member with no preference, in a workspace with no team default,
 * received before team mail could be batched. Recorded on the code that sent
 * everything at once: it must keep holding.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

import { db, emailOutbox, jobHiringTeam, member, teamEmailQueue, user } from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

vi.mock("@/lib/auth", () => ({}));
vi.mock("@/server/events/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/events/emit")>()),
  emitRealtimeInvalidation: vi.fn(async () => undefined),
}));
vi.mock("@/lib/email", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/email")>()),
  sendWorkspaceEmail: vi.fn(async () => false),
}));

import { sendApplicationReceivedEmails } from "@/features/applications/notifications";

import { decide } from "./decide";
import { notify } from "./notify";

describe.skipIf(!runPipelineIntegration)("team mail with nothing chosen", () => {
  let fx: PipelineFixture;
  const teammate = `char-${randomUUID()}`;
  const address = `${teammate}@example.test`;

  beforeAll(async () => {
    fx = await createPipelineFixture();
    await db.insert(user).values({
      id: teammate,
      name: "Team Mate",
      email: address,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await db.insert(member).values({
      id: teammate,
      organizationId: fx.workspaceId,
      userId: teammate,
      role: "recruiter",
      createdAt: new Date(),
    });
    await db
      .insert(jobHiringTeam)
      .values({ workspaceId: fx.workspaceId, jobId: fx.jobId, userId: teammate });
  });
  afterAll(async () => {
    await fx?.cleanup();
    await db.delete(user).where(eq(user.id, teammate));
  });

  const outbox = () =>
    db
      .select({ kind: emailOutbox.kind, sendAt: emailOutbox.sendAt, payload: emailOutbox.payload })
      .from(emailOutbox)
      .where(eq(emailOutbox.workspaceId, fx.workspaceId));

  it("emails the team about a new application at once, and nothing about a mention", async () => {
    const { applicationId, candidateId } = await fx.addApplication({
      stageId: fx.stages.screening!.id,
    });
    const { team } = await decide({
      workspaceId: fx.workspaceId,
      actorUserId: null,
      surface: "system",
      event: { kind: "team", type: "application.new", applicationId },
    });
    expect(team.map((row) => [row.userId, row.email.mode])).toContainEqual([teammate, "now"]);

    await sendApplicationReceivedEmails({
      workspaceId: fx.workspaceId,
      candidateId,
      applicationId,
      candidateName: "Ana Sample",
      candidateFirstName: "Ana",
      candidateEmail: "ana@applicant.example.test",
      jobTitle: "Engineer",
      workspaceName: "Fixture",
      workspaceSlug: "fixture",
      ownerEmails: [],
      ownerRecipients: [{ userId: teammate, email: address, preferredEmailLocale: null, mode: "now" }],
    } as never);
    await notify({
      workspaceId: fx.workspaceId,
      actorUserId: fx.userId,
      surface: "dashboard",
      event: { kind: "team", type: "mention", candidateId, recipients: [teammate] },
      notificationType: "note.mentioned",
      title: "Someone mentioned you",
      dedupeKey: `mention:${randomUUID()}`,
    });

    const rows = await outbox();
    expect(rows.map((row) => [row.kind, row.sendAt]).sort()).toEqual([
      ["application.received.candidate", null],
      ["application.received.recruiter", null],
    ]);
    expect(rows.find((row) => row.kind === "application.received.recruiter")!.payload).toMatchObject({
      ownerEmail: address,
      candidateName: "Ana Sample",
      applicationId,
    });
    expect(await db.$count(teamEmailQueue, eq(teamEmailQueue.workspaceId, fx.workspaceId))).toBe(0);
  });
});
