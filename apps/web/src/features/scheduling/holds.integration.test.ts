import { randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  applications,
  customRoles,
  db,
  interviewHolds,
  interviewInvitations,
  interviews,
  interviewTemplates,
  jobs,
  jobStages,
  member,
} from "@harly/db";

import { createInterviewFixture, type InterviewFixture } from "@/features/interviews/test-fixture";
import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined }),
}));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
vi.mock("@/server/webhooks/emit", () => ({ emitWebhookEvent: vi.fn(async () => undefined) }));
vi.mock("@/server/events/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/events/emit")>()),
  publishPersistedDomainEvents: vi.fn(async () => undefined),
}));

import { createInterview } from "@/features/interviews/lifecycle";
import { updateStage } from "@/features/pipeline/stage-lifecycle";

import { loadSlotPeople } from "./availability";
import { bookInvitation } from "./booking";
import { heldPeople, loadScheduleContext } from "./context";
import { defaultTemplateFor, getJobInterviewType, setJobInterviewType } from "./defaults";
import { createInvitation, listInvitations, previewSlots, revokeInvitation, updateInvitation } from "./invitations";
import { closingInvitation } from "./on-behalf";
import { loadPublicInvitation } from "./public";
import { archiveTemplate, createStarterTemplates, listTemplates, saveTemplate, templateUsage } from "./templates";
import { invitationToken } from "./token";

const DAY = 86_400_000;

describe.skipIf(!runPipelineIntegration)("held times, interview types and booking for a candidate (database)", () => {
  let fx: InterviewFixture;
  let other: InterviewFixture;
  let ana: string;
  let bo: string;
  let cy: string;

  const ctx = () => ({ workspaceId: fx.workspaceId, actorUserId: fx.userId });
  const rules = (over: Record<string, unknown> = {}) => ({
    v: 1 as const,
    type: "technical" as const,
    mode: "video" as const,
    durationMins: 60,
    horizonDays: 14,
    groups: [{ mode: "all" as const, userIds: [ana] }],
    ...over,
  });
  const application = () => fx.addApplication({ stageId: fx.stages.interview!.id });
  const free = async (over: Record<string, unknown> = {}, invitationId?: string) =>
    (
      await previewSlots(ctx(), {
        applicationId: fx.applicationId,
        rules: rules(over),
        invitationId,
        all: true,
      })
    ).slots;
  const offer = (starts: string[]) => starts.map((start) => ({ start, end: start }));
  const holdsOf = (invitationId: string) =>
    db.select().from(interviewHolds).where(eq(interviewHolds.invitationId, invitationId));
  const invite = async (
    starts: string[],
    over: Record<string, unknown> = {},
    applicationId?: string,
  ) =>
    (
      await createInvitation(ctx(), {
        applicationId: applicationId ?? (await application()).applicationId,
        rules: rules(over),
        offeredSlots: offer(starts),
        holdSlots: true,
        sendEmail: false,
      })
    ).invitation;
  const rowOf = async (id: string) =>
    (await db.select().from(interviewInvitations).where(eq(interviewInvitations.id, id)))[0]!;
  const page = async (id: string) => {
    const row = await rowOf(id);
    return loadPublicInvitation(invitationToken(row.id, row.tokenVersion));
  };
  const book = async (id: string, startsAt: string) => {
    const row = await rowOf(id);
    return bookInvitation({
      invitationId: id,
      tokenVersion: row.tokenVersion,
      startsAt: new Date(startsAt),
      timeZone: "Europe/Madrid",
    });
  };

  beforeAll(async () => {
    other = await createInterviewFixture();
  });
  afterAll(async () => {
    await other.cleanup();
  });
  beforeEach(async () => {
    fx = await createInterviewFixture();
    ana = await fx.addMember();
    bo = await fx.addMember();
    cy = await fx.addMember();
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await fx.cleanup();
  });

  describe("holding offered times", () => {
    it("blocks the time for others, with its buffers, and not for its own link", async () => {
      const [first, , , later] = await free();
      const invitation = await invite([first!], { bufferBeforeMins: 30, bufferAfterMins: 15 });

      const [hold] = await holdsOf(invitation.id);
      expect(hold!.userId).toBe(ana);
      expect(hold!.startsAt.getTime()).toBe(Date.parse(first!) - 30 * 60_000);
      expect(hold!.endsAt.getTime()).toBe(Date.parse(first!) + 75 * 60_000);
      expect(invitation).toMatchObject({ holdsTimes: true, offeredSlots: [first] });
      const others = await free();
      expect(others).not.toContain(first);
      expect(others).toContain(later);
      await expect(page(invitation.id)).resolves.toMatchObject({ state: "open", slots: [first] });
      await expect(
        heldPeople(ctx(), { userIds: [ana, bo], startsAt: new Date(first!), durationMins: 30 }),
      ).resolves.toHaveLength(1);
    });

    it("holds everyone who must attend and one of each 'one of' group", async () => {
      const groups = [
        { mode: "all", userIds: [ana] },
        { mode: "one", userIds: [bo, cy] },
      ];
      const [first] = await free({ groups });
      const invitation = await invite([first!], { groups });
      const users = (await holdsOf(invitation.id)).map((hold) => hold.userId);
      expect(users).toHaveLength(2);
      expect(users).toContain(ana);
      // The other of the pair is still free for someone else at that time.
      const spare = users.includes(bo) ? cy : bo;
      expect(await free({ groups: [{ mode: "all", userIds: [spare] }] })).toContain(first);
    });

    it("gives a time to exactly one of the people offering it at once, leaving nothing behind", async () => {
      const [first] = await free();
      const applicationIds = [];
      for (let index = 0; index < 8; index += 1) applicationIds.push((await application()).applicationId);

      const outcomes = await Promise.allSettled(applicationIds.map((id) => invite([first!], {}, id)));

      expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
      for (const outcome of outcomes) {
        if (outcome.status === "rejected") expect(outcome.reason).toMatchObject({ code: "slot_taken" });
      }
      const rows = await db
        .select()
        .from(interviewInvitations)
        .where(eq(interviewInvitations.workspaceId, fx.workspaceId));
      expect(rows).toHaveLength(1);
      expect(await holdsOf(rows[0]!.id)).toHaveLength(1);
    });

    it("never lets a hold and another candidate's booking take the same time", async () => {
      const [first] = await free();
      const open = (
        await createInvitation(ctx(), {
          applicationId: (await application()).applicationId,
          rules: rules(),
          sendEmail: false,
        })
      ).invitation;
      const next = (await application()).applicationId;

      const [booking, holding] = await Promise.allSettled([book(open.id, first!), invite([first!], {}, next)]);

      const booked = booking.status === "fulfilled" && booking.value.status === "booked";
      expect([booked, holding.status === "fulfilled"].filter(Boolean)).toHaveLength(1);
    });

    it("counts toward the daily limit, so a held time can always be booked", async () => {
      const all = await free();
      // A day in the middle of the window, whole whatever time the test runs.
      const day = [...new Set(all.map((slot) => slot.slice(0, 10)))][3]!;
      const onDay = async () => (await free()).filter((slot) => slot.startsWith(day));
      const sameDay = await onDay();
      for (let index = 0; index < 3; index += 1) {
        await createInterview(
          { ...ctx(), via: "dashboard" },
          {
            ...(await application()),
            interviewerId: ana,
            type: "screening",
            mode: "video",
            scheduledAt: new Date(Date.parse(sameDay.at(-1)!) - index * 2 * 3_600_000),
            durationMins: 30,
          },
          { notifyCandidate: false },
        );
      }
      const openToday = await onDay();
      // Two times offered by one invitation count once.
      const invitation = await invite([openToday[0]!, openToday[1]!]);

      expect(await onDay()).toEqual([]);
      await expect(book(invitation.id, openToday[1]!)).resolves.toMatchObject({ status: "booked" });
    });

    it.each(["revoked", "changed", "expired", "booked", "withdrawn", "job closed"])(
      "releases the time when the invitation is %s",
      async (how) => {
        const [first, second] = await free();
        const applicationId = (await application()).applicationId;
        const invitation = await invite([first!], {}, applicationId);
        expect(await free()).not.toContain(first);

        if (how === "revoked") await revokeInvitation(ctx(), invitation.id);
        if (how === "changed") {
          await updateInvitation(ctx(), invitation.id, {
            rules: rules(),
            offeredSlots: offer([second!]),
            holdSlots: true,
          });
          expect(await free()).not.toContain(second);
        }
        // Without any sweep having run.
        if (how === "expired") {
          await db
            .update(interviewInvitations)
            .set({ expiresAt: new Date(Date.now() - DAY) })
            .where(eq(interviewInvitations.id, invitation.id));
        }
        if (how === "booked") {
          await book(invitation.id, first!);
          expect(await holdsOf(invitation.id)).toEqual([]);
          // The interview itself keeps the time now.
          return;
        }
        if (how === "withdrawn") {
          await db.update(applications).set({ status: "withdrawn" }).where(eq(applications.id, applicationId));
        }
        if (how === "job closed") {
          await db.update(jobs).set({ status: "closed" }).where(eq(jobs.id, fx.jobId));
        }

        expect(
          (await loadSlotPeople({
            workspaceId: fx.workspaceId,
            userIds: [ana],
            window: { from: new Date(), to: new Date(Date.now() + 14 * DAY) },
          })).people.get(ana)!.busy.map((block) => block.start.toISOString()),
        ).not.toContain(first);
      },
    );

    it("keeps the offer on a change without holding, and drops it when offering everything", async () => {
      const [first] = await free();
      const invitation = await invite([first!]);
      const unheld = await updateInvitation(ctx(), invitation.id, {
        rules: rules(),
        offeredSlots: offer([first!]),
      });
      expect(unheld.invitation).toMatchObject({ holdsTimes: false, offeredSlots: [first] });
      expect(await holdsOf(invitation.id)).toEqual([]);
    });

    it("refuses a time that is not free and creates nothing", async () => {
      const [first] = await free();
      await invite([first!]);
      const applicationId = (await application()).applicationId;
      await expect(invite([first!], {}, applicationId)).rejects.toMatchObject({ code: "slot_taken" });
      expect(await listInvitations(ctx(), { applicationId })).toEqual([]);
    });

    it("says who of an invitation is no longer there", async () => {
      const [first] = await free();
      const invitation = await invite([first!]);
      await db
        .update(member)
        .set({ status: "suspended" })
        .where(and(eq(member.organizationId, fx.workspaceId), eq(member.userId, ana)));
      const [listed] = await listInvitations(ctx(), { applicationId: invitation.applicationId });
      expect(listed!.unavailablePeople).toEqual([expect.stringContaining("Interviewer")]);
    });
  });

  describe("interview types", () => {
    const save = (name: string, over: Record<string, unknown> = {}) =>
      saveTemplate(ctx(), { name, rules: rules(over) });

    it("never changes a sent invitation when edited or archived", async () => {
      const template = await save("Original");
      const { invitation } = await createInvitation(ctx(), {
        applicationId: fx.applicationId,
        templateId: template.id,
        sendEmail: false,
      });
      await saveTemplate(ctx(), { id: template.id, name: "Renamed", rules: rules({ durationMins: 30 }) });
      await archiveTemplate(ctx(), template.id);

      const [listed] = await listInvitations(ctx(), { applicationId: fx.applicationId });
      expect(listed).toMatchObject({ id: invitation.id, state: "waiting", rules: { durationMins: 60 } });
      await expect(page(invitation.id)).resolves.toMatchObject({ state: "open", header: { durationMins: 60 } });
    });

    it("offers the stage's type, else the job's, else none; archiving clears both", async () => {
      const forJob = await save("For the job");
      const forStage = await save("For the stage");
      await expect(defaultTemplateFor(ctx(), fx.applicationId)).resolves.toBeNull();
      await setJobInterviewType(ctx(), fx.jobId, forJob.id);
      await expect(defaultTemplateFor(ctx(), fx.applicationId)).resolves.toBe(forJob.id);
      await updateStage({
        ...ctx(),
        jobId: fx.jobId,
        stageId: fx.stages.interview!.id,
        patch: { interviewTemplateId: forStage.id },
      });
      await expect(defaultTemplateFor(ctx(), fx.applicationId)).resolves.toBe(forStage.id);
      await expect(templateUsage(ctx())).resolves.toEqual({
        [forJob.id]: { jobs: 1, stages: 0 },
        [forStage.id]: { jobs: 0, stages: 1 },
      });

      await archiveTemplate(ctx(), forStage.id);
      await expect(defaultTemplateFor(ctx(), fx.applicationId)).resolves.toBe(forJob.id);
      const [stage] = await db.select().from(jobStages).where(eq(jobStages.id, fx.stages.interview!.id));
      expect(stage!.interviewTemplateId).toBeNull();
    });

    it("refuses another workspace's type as a default", async () => {
      const [foreign] = await db
        .insert(interviewTemplates)
        .values({ workspaceId: other.workspaceId, name: "Foreign", rules: rules() })
        .returning();
      await expect(setJobInterviewType(ctx(), fx.jobId, foreign!.id)).rejects.toMatchObject({ code: "not_found" });
      await expect(
        updateStage({
          ...ctx(),
          jobId: fx.jobId,
          stageId: fx.stages.interview!.id,
          patch: { interviewTemplateId: foreign!.id },
        }),
      ).rejects.toThrow("Interview type not found.");
    });

    it("makes the starting types only on request and only once", async () => {
      expect(await listTemplates(ctx())).toEqual([]);
      const starters = [
        { name: "Screening", type: "screening" as const, durationMins: 30 },
        { name: "Technical", type: "technical" as const, durationMins: 60 },
      ];
      const made = await Promise.all([1, 2, 3, 4].map(() => createStarterTemplates(ctx(), starters)));
      expect(made.reduce((total, count) => total + count, 0)).toBe(2);
      expect((await listTemplates(ctx())).map((template) => template.name)).toEqual(["Screening", "Technical"]);
    });
  });

  describe("booking on the candidate's behalf", () => {
    const byHand = async (invitationId: string, applicationId: string, candidateId: string, startsAt: string) =>
      createInterview(
        { ...ctx(), via: "dashboard" },
        {
          applicationId,
          candidateId,
          interviewerId: ana,
          type: "technical",
          mode: "video",
          scheduledAt: new Date(startsAt),
          durationMins: 60,
        },
        { notifyCandidate: false, closing: await closingInvitation(ctx(), invitationId, applicationId) },
      );
    const scheduled = (applicationId: string) =>
      db.select().from(interviews).where(eq(interviews.applicationId, applicationId));

    it("creates the interview, closes the link and releases its times", async () => {
      const [first, second] = await free();
      const who = await application();
      const invitation = await invite([first!, second!], {}, who.applicationId);

      await byHand(invitation.id, who.applicationId, who.candidateId, first!);

      const [made] = await scheduled(who.applicationId);
      expect((await rowOf(invitation.id)).interviewId).toBe(made!.id);
      expect(await holdsOf(invitation.id)).toEqual([]);
      const [listed] = await listInvitations(ctx(), { applicationId: who.applicationId });
      expect(listed).toMatchObject({ state: "booked_by_team", bookingUrl: null });
      await expect(page(invitation.id)).resolves.toMatchObject({ state: "closed" });
      await expect(byHand(invitation.id, who.applicationId, who.candidateId, second!)).rejects.toMatchObject({
        code: "not_open",
      });
      expect(await scheduled(who.applicationId)).toHaveLength(1);
    });

    it("gives one interview when the candidate books at the same time", async () => {
      const [first, , third] = await free();
      const who = await application();
      const invitation = await invite([first!], {}, who.applicationId);

      await Promise.allSettled([
        book(invitation.id, first!),
        byHand(invitation.id, who.applicationId, who.candidateId, third!),
      ]);

      expect(await scheduled(who.applicationId)).toHaveLength(1);
    });

    it("refuses the invitation of another application", async () => {
      const [first] = await free();
      const invitation = await invite([first!]);
      const who = await application();
      await expect(byHand(invitation.id, who.applicationId, who.candidateId, first!)).rejects.toMatchObject({
        code: "not_open",
      });
      expect(await scheduled(who.applicationId)).toEqual([]);
    });
  });

  describe("permissions and job scope", () => {
    it("refuses members without interviews:manage and other workspaces", async () => {
      const interviewer = { workspaceId: fx.workspaceId, actorUserId: ana };
      const foreign = { workspaceId: other.workspaceId, actorUserId: other.userId };
      for (const call of [
        () => loadScheduleContext(interviewer, fx.applicationId),
        () => heldPeople(interviewer, { userIds: [ana], startsAt: new Date(), durationMins: 30 }),
        () => defaultTemplateFor(interviewer, fx.applicationId),
        () => getJobInterviewType(interviewer, fx.jobId),
        () => createStarterTemplates(interviewer, []),
        () => closingInvitation(interviewer, randomUUID(), fx.applicationId),
      ]) {
        await expect(call()).rejects.toMatchObject({ code: "forbidden" });
      }
      await expect(loadScheduleContext(foreign, fx.applicationId)).rejects.toMatchObject({ code: "not_found" });
      await expect(getJobInterviewType(foreign, fx.jobId)).rejects.toMatchObject({ code: "not_found" });
      await expect(defaultTemplateFor(foreign, fx.applicationId)).resolves.toBeNull();
      await expect(heldPeople(foreign, { userIds: [ana], startsAt: new Date(), durationMins: 30 })).resolves.toEqual([]);
    });

    it("keeps someone limited to other jobs out", async () => {
      await db.insert(customRoles).values({
        workspaceId: fx.workspaceId,
        key: "assigned-recruiter",
        name: "Assigned recruiter",
        permissions: ["interviews:manage", "jobs:edit", "candidates:view", "jobs:view"],
        scope: { jobAccess: "assigned" },
      });
      const limited = { workspaceId: fx.workspaceId, actorUserId: await fx.addMember({ role: "assigned-recruiter" }) };
      await expect(loadScheduleContext(limited, fx.applicationId)).rejects.toMatchObject({ code: "not_found" });
      await expect(getJobInterviewType(limited, fx.jobId)).rejects.toMatchObject({ code: "not_found" });
      await expect(defaultTemplateFor(limited, fx.applicationId)).resolves.toBeNull();
    });
  });

  it("finds free times for 20 people over four weeks with as many queries as for one", async () => {
    const people = [ana, bo, cy];
    while (people.length < 20) people.push(await fx.addMember());
    const measure = async (userIds: string[]) => {
      const select = vi.spyOn(db, "select");
      const distinct = vi.spyOn(db, "selectDistinct");
      const result = await previewSlots(ctx(), {
        applicationId: fx.applicationId,
        all: true,
        rules: rules({ horizonDays: 28, groups: [{ mode: "all", userIds }] }),
      });
      const queries = select.mock.calls.length + distinct.mock.calls.length;
      vi.restoreAllMocks();
      return { queries, count: result.count, people: result.people.length };
    };
    const one = await measure([ana]);
    const twenty = await measure(people);
    expect(twenty.people).toBe(20);
    expect(twenty.count).toBeGreaterThan(100);
    expect(twenty.queries).toBe(one.queries);
    expect(twenty.queries).toBeLessThanOrEqual(20);
  });
});
