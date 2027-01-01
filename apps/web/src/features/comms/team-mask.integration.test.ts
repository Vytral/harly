import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  candidates,
  db,
  interviewInvitations,
  interviews,
  member,
  user,
  workspaceSettings,
} from "@harly/db";
import { renderEmailText } from "@harly/emails";

import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";

const mocks = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("@/lib/email", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/email")>()),
  sendWorkspaceEmail: mocks.send,
}));

import { enqueueEmailOutbox, processEmailOutbox } from "@/lib/email/outbox-processor";

describe.skipIf(!runPipelineIntegration)("email to the team with review without names", () => {
  let fixture: PipelineFixture;
  let applicationId = "";
  let candidateId = "";
  let interviewId = "";
  let invitationId = "";
  let teammate = "";
  // Synthetic, with an apostrophe: HTML writes it another way.
  const person = { firstName: "Zelmira", lastName: "O'Quimbaya", email: "" };
  const secrets = [/Zelmira/, /Quimbaya/];

  beforeAll(async () => {
    fixture = await createPipelineFixture();
    ({ applicationId, candidateId } = await fixture.addApplication({ stageId: fixture.stages.interview!.id }));
    person.email = `zq-${randomUUID()}@example.test`;
    await db.update(candidates).set(person).where(eq(candidates.id, candidateId));
    await db.insert(workspaceSettings).values({ organizationId: fixture.workspaceId, aiResumeAnonymization: true });
    teammate = `teammate-${randomUUID()}@example.test`;
    const [owner] = await db.select().from(user).where(eq(user.id, fixture.userId));
    teammate = owner!.email;
    await db.insert(member).values({
      id: randomUUID(),
      organizationId: fixture.workspaceId,
      userId: fixture.userId,
      role: "owner",
      createdAt: new Date(),
    });
    interviewId = randomUUID();
    await db.insert(interviews).values({
      id: interviewId,
      workspaceId: fixture.workspaceId,
      applicationId,
      candidateId,
      jobId: fixture.jobId,
      scheduledAt: new Date("2031-03-04T15:30:00.000Z"),
    });
    invitationId = randomUUID();
    await db.insert(interviewInvitations).values({
      id: invitationId,
      workspaceId: fixture.workspaceId,
      applicationId,
      candidateId,
      jobId: fixture.jobId,
      rules: { v: 1, type: "technical", mode: "video", durationMins: 45, groups: [{ mode: "all", userIds: [fixture.userId] }] },
      expiresAt: new Date("2031-03-15T12:00:00.000Z"),
    });
  });

  afterAll(async () => {
    await fixture?.cleanup();
  });

  /** Everything the provider is handed for one queued email, as text. */
  async function sent(kind: string, payload: Record<string, unknown>) {
    mocks.send.mockReset();
    mocks.send.mockResolvedValue({ id: randomUUID(), provider: "resend" });
    const id = await enqueueEmailOutbox(fixture.workspaceId, kind, payload, `${kind}:${randomUUID()}`);
    await processEmailOutbox({ ids: [id!], workspaceId: fixture.workspaceId });
    expect(mocks.send).toHaveBeenCalledTimes(1);
    const options = mocks.send.mock.calls[0]![1] as {
      subject: string;
      react: React.ReactElement;
      attachments?: { content: string | Buffer }[];
    };
    const files = (options.attachments ?? []).map((file) =>
      Buffer.isBuffer(file.content) ? file.content.toString("utf8") : file.content,
    );
    return [options.subject, await renderEmailText(options.react), ...files].join("\n");
  }

  const full = () => `${person.firstName} ${person.lastName}`;
  const cases: [string, () => Record<string, unknown>][] = [
    ["application.received.recruiter", () => ({
      ownerEmail: teammate, candidateName: full(), candidateEmail: person.email, candidateId, applicationId, jobTitle: "Engineer",
    })],
    ["interview.interviewer", () => ({
      recipientEmail: teammate, action: "scheduled", candidateName: full(), companyName: "Co", jobTitle: "Engineer",
      scheduledAt: "2031-03-04T15:30:00.000Z", location: `Room of ${person.firstName}`, notes: `Ask ${person.lastName} about queues.`,
      interviewId, revision: 1,
    })],
    ["interview.times.needed", () => ({
      recipientUserId: fixture.userId, recipientEmail: teammate, noticeKey: "n", invitationId, reason: "no_slots",
      candidateName: full(), companyName: "Co", jobTitle: "Engineer", candidateUrl: "https://ats.example.test/x",
    })],
    ["automation.email", () => ({
      to: teammate, subject: `Look at ${full()}`, bodyHtml: `<p>${person.firstName} O&#39;Quimbaya, ${person.email}</p>`, candidateId,
    })],
  ];

  it.each(cases)("%s names nobody", async (kind, payload) => {
    const text = await sent(kind, payload());
    for (const secret of [...secrets, new RegExp(person.email)]) expect(text).not.toMatch(secret);
    expect(text).toContain("[name hidden]");
  });

  it("keeps the link to the person", async () => {
    const [, payload] = cases[0]!;
    expect(await sent("application.received.recruiter", payload())).toContain(`/dashboard/candidates/${candidateId}`);
  });

  it("leaves the candidate's own mail alone, and names people when the setting is off", async () => {
    const own = { to: person.email, subject: `Hello ${person.firstName}`, bodyHtml: "<p>Hi</p>", candidateId };
    expect(await sent("automation.email", own)).toContain("Zelmira");
    await db
      .update(workspaceSettings)
      .set({ aiResumeAnonymization: false })
      .where(eq(workspaceSettings.organizationId, fixture.workspaceId));
    const [, payload] = cases[0]!;
    expect(await sent("application.received.recruiter", payload())).toContain("Zelmira");
  });
});
