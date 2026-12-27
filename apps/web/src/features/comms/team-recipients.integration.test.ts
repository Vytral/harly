import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";

import {
  candidates,
  customRoles,
  db,
  emailOutbox,
  jobHiringTeam,
  member,
  notifications,
  user,
} from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

vi.mock("@/server/events/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/events/emit")>()),
  emitRealtimeInvalidation: vi.fn(async () => undefined),
}));
// Only who is queued matters here, not delivery.
vi.mock("@/lib/email/outbox-processor", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/email/outbox-processor")>()),
  processEmailOutbox: vi.fn(async () => undefined),
}));

import { createApplication } from "@/features/applications/create-application";
import {
  notifyEmailDeliveryProblem,
  notifyInboundEmail,
  notifyInboxEvent,
  notifyPrivacyRequest,
} from "@/server/notify/inbox";

const EVERYONE = [
  "owner",
  "admin",
  "recruiter",
  "hiringManager",
  "interviewer",
  "noCandidates",
  "outsider",
  "suspended",
  "applicant",
] as const;
type Who = (typeof EVERYONE)[number];

/**
 * Who 0.6.4 told, captured by running these cases against it, minus the two
 * approved removals: members who may not open the candidate or job (role,
 * role scope, or no longer active), and the member who is the candidate.
 */
describe.skipIf(!runPipelineIntegration)("team notice recipients (database)", () => {
  let fx: PipelineFixture;
  let teamless: { jobId: string; stages: PipelineFixture["stages"] };
  const ids = {} as Record<Who, string>;
  const emails = {} as Record<Who, string>;

  async function addMember(who: Who, role: string, status: "active" | "suspended" = "active") {
    const id = `member-${randomUUID()}`;
    ids[who] = id;
    emails[who] = `${who}-${id}@example.test`;
    await db.insert(user).values({
      id,
      name: who,
      email: emails[who],
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await db.insert(member).values({
      id,
      organizationId: fx.workspaceId,
      userId: id,
      role,
      status,
      createdAt: new Date(),
    });
  }

  beforeAll(async () => {
    fx = await createPipelineFixture();
    teamless = await fx.addJob();
    await db.insert(customRoles).values({
      workspaceId: fx.workspaceId,
      key: "jobs-only",
      name: "Jobs only",
      permissions: ["jobs:view"],
      scope: {},
    });
    await addMember("owner", "owner");
    await addMember("admin", "admin");
    await addMember("recruiter", "recruiter");
    await addMember("hiringManager", "hiring_manager");
    await addMember("interviewer", "interviewer");
    await addMember("noCandidates", "jobs-only");
    await addMember("outsider", "interviewer");
    await addMember("suspended", "recruiter", "suspended");
    await addMember("applicant", "recruiter");
    await db.insert(jobHiringTeam).values(
      (
        ["recruiter", "hiringManager", "interviewer", "noCandidates", "suspended", "applicant"] as const
      ).map((who) => ({ workspaceId: fx.workspaceId, jobId: fx.jobId, userId: ids[who] })),
    );
  });
  afterAll(async () => {
    await fx?.cleanup();
    for (const id of Object.values(ids)) await db.delete(user).where(eq(user.id, id));
  });

  const names = (userIds: string[]) =>
    EVERYONE.filter((who) => userIds.includes(ids[who])).sort();
  const sorted = (...who: Who[]) => [...who].sort();

  async function told(dedupeKey: string) {
    const rows = await db
      .select({ userId: notifications.userId })
      .from(notifications)
      .where(
        and(eq(notifications.workspaceId, fx.workspaceId), eq(notifications.dedupeKey, dedupeKey)),
      );
    return names(rows.map((row) => row.userId));
  }

  /** An application on `jobId` whose candidate has the applicant member's address, written differently. */
  async function internalApplication(jobId: string, stageId: string) {
    const added = await fx.addApplication({ jobId, stageId });
    const [local, domain] = emails.applicant.split("@");
    await db
      .update(candidates)
      .set({ email: `  ${local!.toUpperCase()}+jobs@${domain} ` })
      .where(eq(candidates.id, added.candidateId));
    return added;
  }

  async function inbox(
    event: Parameters<typeof notifyInboxEvent>[1],
    data: Record<string, unknown>,
    actor?: Who,
  ) {
    const eventId = randomUUID();
    await notifyInboxEvent(fx.workspaceId, event, data, actor ? ids[actor] : undefined, eventId);
    return told(`event:${eventId}`);
  }

  const external = async (jobId = fx.jobId, stages = fx.stages) =>
    fx.addApplication({ jobId, stageId: stages.screening!.id });
  const moved = (applicationId: string, candidateId: string, jobId: string) => ({
    application: { id: applicationId, jobId, candidateId },
    candidate: { id: candidateId, name: "Fixture Person" },
    job: { id: jobId, title: "Fixture job" },
  });

  it("job team, owners and admins hear of a candidate, never the actor", async () => {
    const app = await external();
    expect(
      await inbox("application.stage_changed", moved(app.applicationId, app.candidateId, fx.jobId), "recruiter"),
    ).toEqual(sorted("owner", "admin", "hiringManager", "interviewer", "applicant"));
  });

  it("says nothing to a member about their own application", async () => {
    const app = await internalApplication(fx.jobId, fx.stages.screening!.id);
    expect(
      await inbox("application.stage_changed", moved(app.applicationId, app.candidateId, fx.jobId)),
    ).toEqual(sorted("owner", "admin", "recruiter", "hiringManager", "interviewer"));
  });

  it("a job without a team reaches every member who may see the candidate", async () => {
    const app = await external(teamless.jobId, teamless.stages);
    expect(
      await inbox("application.created", moved(app.applicationId, app.candidateId, teamless.jobId)),
    ).toEqual(sorted("owner", "admin", "recruiter", "hiringManager", "applicant"));
  });

  it("publishing a job reaches every member who may see it", async () => {
    expect(await inbox("job.published", { job: { id: fx.jobId, title: "Fixture job" } }, "owner")).toEqual(
      sorted("admin", "recruiter", "hiringManager", "interviewer", "noCandidates", "applicant"),
    );
  });

  it("an event about no record reaches every active member", async () => {
    expect(await inbox("task.created", { task: { id: randomUUID(), status: "pending" } })).toEqual(
      sorted(...EVERYONE.filter((who) => who !== "suspended")),
    );
  });

  it("a reply goes to the team and the thread, or to the admins without a job", async () => {
    const app = await external();
    const messageId = randomUUID();
    await notifyInboundEmail({
      workspaceId: fx.workspaceId,
      jobId: fx.jobId,
      candidateId: app.candidateId,
      candidateName: "Fixture Person",
      subject: "Hello",
      messageId,
    });
    expect(await told(`email:${messageId}`)).toEqual(
      sorted("recruiter", "hiringManager", "interviewer", "applicant"),
    );
    const unlinked = randomUUID();
    await notifyInboundEmail({
      workspaceId: fx.workspaceId,
      jobId: null,
      candidateId: null,
      candidateName: "Someone",
      subject: "Hello",
      messageId: unlinked,
    });
    expect(await told(`email:${unlinked}`)).toEqual(sorted("owner", "admin"));
  });

  it("an erasure request goes to owners and admins", async () => {
    const app = await external();
    const requestId = randomUUID();
    await notifyPrivacyRequest({
      workspaceId: fx.workspaceId,
      candidateId: app.candidateId,
      candidateName: "Fixture Person",
      requestId,
    });
    expect(await told(`privacy-request:${requestId}`)).toEqual(sorted("owner", "admin"));
  });

  it("a delivery problem goes to the sender and the admins, the sender included", async () => {
    const outboxId = randomUUID();
    await notifyEmailDeliveryProblem({
      workspaceId: fx.workspaceId,
      outboxId,
      problem: "bounced",
      recipientEmail: "nobody@example.test",
      actorId: ids.recruiter,
    });
    expect(await told(`email-bounced:${outboxId}`)).toEqual(sorted("owner", "admin", "recruiter"));
  });

  async function apply(jobId: string, email: string) {
    const outcome = await createApplication({
      workspaceId: fx.workspaceId,
      jobId,
      channel: "public_form",
      candidate: {
        kind: "profile",
        values: {
          firstName: "Fixture",
          lastName: "Applicant",
          email,
          phone: "",
          educationEntries: [],
          experienceEntries: [],
          questionAnswers: {},
        },
      },
    });
    if (!outcome.ok) throw new Error(outcome.code);
    const rows = await db
      .select({ payload: emailOutbox.payload })
      .from(emailOutbox)
      .where(
        and(
          eq(emailOutbox.workspaceId, fx.workspaceId),
          eq(emailOutbox.kind, "application.received.recruiter"),
        ),
      );
    const queued = rows
      .map((row) => row.payload as { applicationId: string; ownerEmail: string })
      .filter((payload) => payload.applicationId === outcome.application.id)
      .map((payload) => payload.ownerEmail);
    return EVERYONE.filter((who) => queued.includes(emails[who])).sort();
  }

  it("emails a new application to the job team", async () => {
    expect(await apply(fx.jobId, `new-${randomUUID()}@example.test`)).toEqual(
      sorted("recruiter", "hiringManager", "interviewer", "applicant"),
    );
    expect(await apply(fx.jobId, emails.applicant.toUpperCase())).toEqual(
      sorted("recruiter", "hiringManager", "interviewer"),
    );
  });

  it("emails a new application on a job without a team to the owners only", async () => {
    expect(await apply(teamless.jobId, `new-${randomUUID()}@example.test`)).toEqual(sorted("owner"));
  });
});
