import { randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  candidates,
  db,
  emailOutbox,
  interviewKits,
  interviews,
  jobs,
  member,
  scorecards,
  user,
  workspaceSettings,
} from "@harly/db";

import en from "../../../messages/en.json";
import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";

const session = vi.hoisted(() => ({ workspaceId: "", candidateId: "", firstName: "Casey", lastName: "Doe", email: "" }));
const staff = vi.hoisted(() => ({ workspaceId: "", userId: "", allowed: true }));

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => ({ value: "portal-token" }) }),
  headers: async () => new Headers(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
  notFound: () => {
    throw new Error("notFound");
  },
}));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
vi.mock("@/lib/portal-auth", () => ({
  PORTAL_SESSION_COOKIE: "portal",
  resolvePortalSession: async () => ({ ...session }),
}));
vi.mock("@/features/portal/PortalShellServer", () => ({
  PortalShell: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/features/workspaces/permissions-server", () => ({
  requirePermission: async () => {
    if (!staff.allowed) throw new Error("forbidden");
    return { organization: { id: staff.workspaceId, slug: "x" }, user: { id: staff.userId, email: "s@example.test" } };
  },
}));
vi.mock("@/features/demo/assert-not-demo", () => ({ assertNotDemo: () => undefined }));
vi.mock("@/lib/public-urls", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/public-urls")>()),
  revalidatePublicBoard: vi.fn(),
}));
vi.mock("@/server/webhooks/emit", () => ({ emitWebhookEvent: vi.fn(async () => undefined) }));
vi.mock("@/server/events/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/events/emit")>()),
  publishPersistedDomainEvents: vi.fn(async () => undefined),
}));

import InterviewPrepPage, { generateMetadata } from "@/app/(portal)/portal/interviews/[interviewId]/page";
import { saveAccommodationContactAction } from "@/features/compliance/actions";
import { getAccommodationContact } from "@/features/compliance/data";
import { closeInterview, createInterview, updateInterview } from "@/features/interviews/lifecycle";
import { toData } from "@/test-support/secrecy/compare";

import { buildInterviewIcs, googleCalendarUrl } from "./interview-calendar";
import type { InterviewPrep } from "./interview-prep";
import { listCandidatePortalNotifications } from "./notification-data";
import { portalCalendarEvent } from "./PortalInterviewItem";

const DAY = 86_400_000;
const inDays = (days: number) => new Date(Date.now() + days * DAY);
/** Text the team writes for itself. None of it may leave for the candidate. */
const CANARIES = {
  notes: "CANARY-internal-notes",
  brief: "CANARY-interview-brief",
  kit: "CANARY-kit-intro",
  question: "CANARY-kit-question",
  scorecard: "CANARY-scorecard-comment",
  candidateNote: "CANARY-reschedule-answer",
};

describe.skipIf(!runPipelineIntegration)("interview preparation page (database)", () => {
  let fx: PipelineFixture;
  let other: PipelineFixture;
  let applicationId: string;
  let candidateId: string;
  let staffName: string;

  const ctx = () => ({ workspaceId: fx.workspaceId, actorUserId: null, via: "system" as const });

  beforeAll(async () => {
    fx = await createPipelineFixture();
    other = await createPipelineFixture();
    await db.insert(member).values({
      id: randomUUID(),
      organizationId: fx.workspaceId,
      userId: fx.userId,
      role: "admin",
      createdAt: new Date(),
    });
    // The fixture names its user like its workspace, which the page does show.
    staffName = "Robin Interviewer";
    await db.update(user).set({ name: staffName }).where(eq(user.id, fx.userId));
    ({ applicationId, candidateId } = await fx.addApplication({ stageId: fx.stages.interview!.id }));
    session.workspaceId = fx.workspaceId;
    session.candidateId = candidateId;
    staff.workspaceId = fx.workspaceId;
    staff.userId = fx.userId;
    await db.insert(interviewKits).values({
      workspaceId: fx.workspaceId,
      jobId: fx.jobId,
      name: "Kit",
      intro: CANARIES.kit,
      items: [{ criterionKey: "k", questions: [CANARIES.question] }],
    });
  });
  afterAll(async () => {
    await fx?.cleanup();
    await other?.cleanup();
  });

  async function book(scheduledAt = inDays(5)) {
    const { interview } = await createInterview(
      ctx(),
      {
        applicationId,
        candidateId,
        title: "Technical interview",
        type: "technical",
        mode: "video",
        scheduledAt,
        durationMins: 45,
        notes: CANARIES.notes,
        candidateMessage: "Bring a laptop.",
        interviewerId: fx.userId,
      },
      { notifyCandidate: true },
    );
    await db
      .update(interviews)
      .set({
        meetLink: "https://meet.example.test/room",
        briefContent: { summary: CANARIES.brief },
        rescheduleRequestNote: CANARIES.candidateNote,
      })
      .where(eq(interviews.id, interview.id));
    return interview.id;
  }

  const page = (interviewId: string) => InterviewPrepPage({ params: Promise.resolve({ interviewId }) });
  const prepOf = async (interviewId: string): Promise<InterviewPrep> =>
    ((await page(interviewId)) as { props: { children: { props: { prep: InterviewPrep } } } }).props.children.props.prep;
  const markup = async (interviewId: string) =>
    renderToStaticMarkup(
      <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
        {await page(interviewId)}
      </NextIntlClientProvider>,
    );

  it("shows the candidate what they need and nothing the team wrote for itself", async () => {
    const id = await book();
    await db.insert(scorecards).values({
      workspaceId: fx.workspaceId,
      candidateId,
      applicationId,
      interviewId: id,
      authorId: fx.userId,
      rating: "strong",
      comment: CANARIES.scorecard,
    });
    const prep = await prepOf(id);
    const event = portalCalendarEvent(prep.interview, "Acme", "With the hiring team");
    const sent = [
      // What the server hands to the browser, and what is drawn from it.
      JSON.stringify(await toData(await page(id))),
      await markup(id),
      JSON.stringify(await generateMetadata()),
      buildInterviewIcs(event),
      googleCalendarUrl(event),
      JSON.stringify(
        await db.select({ payload: emailOutbox.payload }).from(emailOutbox).where(
          and(eq(emailOutbox.workspaceId, fx.workspaceId), eq(emailOutbox.kind, "interview.scheduled")),
        ),
      ),
      JSON.stringify(await listCandidatePortalNotifications({ workspaceId: fx.workspaceId, candidateId })),
    ];
    for (const output of sent) {
      for (const canary of Object.values(CANARIES)) expect(output).not.toContain(canary);
    }
    // The workspace does not show the hiring team in the portal. The interview
    // email (index 5) has always named the interviewer and is not changed here.
    for (const output of sent.filter((_, index) => index !== 5)) expect(output).not.toContain(staffName);
    expect(sent[1]).toContain("Bring a laptop.");
    expect(sent[1]).toContain('href="https://meet.example.test/room"');
    // The invitation email is really there to have been checked.
    expect(sent[5]).toContain("Technical");
  });

  it("names the people only when the workspace shows the hiring team", async () => {
    const id = await book(inDays(6));
    expect((await prepOf(id)).interview.interviewerName).toBeNull();
    await db
      .insert(workspaceSettings)
      .values({ organizationId: fx.workspaceId, portalShowHiringTeam: true })
      .onConflictDoUpdate({ target: workspaceSettings.organizationId, set: { portalShowHiringTeam: true } });
    expect((await prepOf(id)).interview.interviewerName).toBe(staffName);
    await db
      .update(workspaceSettings)
      .set({ portalShowHiringTeam: false })
      .where(eq(workspaceSettings.organizationId, fx.workspaceId));
  });

  it("answers the same for another candidate's, another workspace's and no interview at all", async () => {
    const id = await book(inDays(7));
    const stranger = await fx.addApplication({ stageId: fx.stages.interview!.id });
    await expect(page(randomUUID())).rejects.toThrow("notFound");
    await expect(page("not-an-id")).rejects.toThrow("notFound");
    session.candidateId = stranger.candidateId;
    await expect(page(id)).rejects.toThrow("notFound");
    session.candidateId = candidateId;
    session.workspaceId = other.workspaceId;
    await expect(page(id)).rejects.toThrow("notFound");
    session.workspaceId = fx.workspaceId;
    await expect(page(id)).resolves.toBeTruthy();
  });

  it("is gone once the candidate or the job is deleted or anonymized", async () => {
    const id = await book(inDays(8));
    for (const column of ["deletedAt", "anonymizedAt"] as const) {
      await db.update(candidates).set({ [column]: new Date() }).where(eq(candidates.id, candidateId));
      await expect(page(id)).rejects.toThrow("notFound");
      await db.update(candidates).set({ [column]: null }).where(eq(candidates.id, candidateId));
    }
    await db.update(jobs).set({ deletedAt: new Date() }).where(eq(jobs.id, fx.jobId));
    await expect(page(id)).rejects.toThrow("notFound");
    await db.update(jobs).set({ deletedAt: null }).where(eq(jobs.id, fx.jobId));
  });

  it("says when an interview moved, was canceled or is over, and offers nothing useless", async () => {
    const id = await book(inDays(9));
    expect(await markup(id)).not.toContain("This interview was moved");
    await updateInterview(ctx(), id, { title: "Renamed" }, { notifyCandidate: false });
    expect((await prepOf(id)).moved).toBe(false);
    await updateInterview(ctx(), id, { scheduledAt: inDays(10) }, { notifyCandidate: false });
    expect(await markup(id)).toContain("This interview was moved");

    await closeInterview(ctx(), id, "canceled", { notifyCandidate: false });
    const canceled = await markup(id);
    expect(canceled).toContain("This interview was canceled.");
    for (const gone of ["meet.example.test", "Bring a laptop.", "Add to calendar", "Confirm", "make it"]) {
      expect(canceled).not.toContain(gone);
    }
    expect((await prepOf(id)).interview.meetingUrl).toBeNull();

    await db.update(interviews).set({ status: "scheduled", scheduledAt: inDays(-1) }).where(eq(interviews.id, id));
    expect((await prepOf(id)).state).toBe("past");
    expect(await markup(id)).not.toContain("meet.example.test");
    await db.update(interviews).set({ status: "completed" }).where(eq(interviews.id, id));
    expect(await markup(id)).toContain("This interview is complete.");

    // Started and not over: they may still join, and can no longer answer.
    await db
      .update(interviews)
      .set({ status: "scheduled", scheduledAt: new Date(Date.now() - 60_000) })
      .where(eq(interviews.id, id));
    const running = await markup(id);
    expect(running).toContain("meet.example.test");
    expect(running).not.toContain("make it");
  });

  it("points interview notices at the page without rewriting what is stored", async () => {
    const id = await book(inDays(11));
    const notices = await listCandidatePortalNotifications({ workspaceId: fx.workspaceId, candidateId });
    expect(notices.map((notice) => notice.href)).toContain(`/portal/interviews/${id}`);
  });

  it("shows the contact only once someone allowed to has set one", async () => {
    const id = await book(inDays(12));
    expect(await markup(id)).not.toContain("Need an adjustment?");

    staff.allowed = false;
    await expect(saveAccommodationContactAction({ text: "x", channel: null, value: "" })).rejects.toThrow("forbidden");
    staff.allowed = true;
    expect(
      (await saveAccommodationContactAction({ text: "", channel: "url", value: "http://example.test" })).ok,
    ).toBe(false);
    expect(await getAccommodationContact(fx.workspaceId)).toBeNull();

    expect(
      await saveAccommodationContactAction({ text: "Tell us.", channel: "email", value: "access@example.test" }),
    ).toEqual({ ok: true });
    expect(await markup(id)).toContain('href="mailto:access@example.test"');
    expect(await getAccommodationContact(other.workspaceId)).toBeNull();

    expect(await saveAccommodationContactAction({ text: "", channel: null, value: "stale" })).toEqual({ ok: true });
    expect(await markup(id)).not.toContain("Need an adjustment?");
  });
});
