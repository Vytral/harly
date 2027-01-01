import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";

import {
  auditLogs,
  db,
  deleteMemberAvailability,
  interviewerAvailability,
  interviewerAvailabilityExceptions,
  interviewHolds,
  interviewInvitations,
  interviewParticipants,
  interviews,
  member,
  user,
  workspaceSettings,
} from "@harly/db";

import { createInterviewFixture, type InterviewFixture } from "@/features/interviews/test-fixture";
import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

vi.mock("@/lib/logger", () => {
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), child: () => logger };
  return { createLogger: () => logger, getServerLogger: () => logger };
});

import {
  AvailabilityError,
  getAvailability,
  getDefaultHours,
  loadSlotPeople,
  saveAvailability,
  saveDefaultHours,
} from "./availability";
import { emptyWeek, type AvailabilityInput } from "./availability-shared";
import { computeSlots } from "./slots";

// A Monday, well before the European clock change on 28 March 2027.
const NOW = new Date("2027-03-01T00:00:00Z");
const window = { from: new Date("2027-03-08T00:00:00Z"), to: new Date("2027-03-15T00:00:00Z") };
const allWeek = (start: string, end: string) =>
  Object.fromEntries(Object.keys(emptyWeek()).map((day) => [day, [{ start, end }]])) as ReturnType<
    typeof emptyWeek
  >;

describe.skipIf(!runPipelineIntegration)("interview availability (database)", () => {
  let fx: InterviewFixture;
  let other: InterviewFixture;
  let coordinator: string;
  let interviewer: string;
  let colleague: string;
  let viewer: string;

  const as = (actorUserId: string, workspaceId = fx.workspaceId) => ({ workspaceId, actorUserId });
  const read = (userId: string, actor = userId, workspaceId = fx.workspaceId) =>
    getAvailability(as(actor, workspaceId), userId, { now: NOW });
  async function save(userId: string, patch: Partial<AvailabilityInput> = {}, actor = userId) {
    const current = await read(userId, actor);
    const input = { ...current.stored, version: current.version, ...patch };
    return saveAvailability(as(actor), userId, input, { now: NOW });
  }
  const load = (userIds: string[], extra: Partial<Parameters<typeof loadSlotPeople>[0]> = {}) =>
    loadSlotPeople({ workspaceId: fx.workspaceId, userIds, window, ...extra });
  const profile = (userId: string, values: Partial<typeof user.$inferInsert>) =>
    db.update(user).set(values).where(eq(user.id, userId));
  const settings = (values: Partial<typeof workspaceSettings.$inferInsert>) =>
    db
      .insert(workspaceSettings)
      .values({ organizationId: fx.workspaceId, ...values })
      .onConflictDoUpdate({ target: workspaceSettings.organizationId, set: values });

  async function addInterview(input: {
    at: string;
    lead?: string | null;
    panel?: string[];
    observers?: string[];
    status?: "scheduled" | "canceled" | "completed";
    buffers?: [number, number];
  }) {
    const [row] = await db
      .insert(interviews)
      .values({
        workspaceId: fx.workspaceId,
        applicationId: fx.applicationId,
        candidateId: fx.candidateId,
        jobId: fx.jobId,
        interviewerId: input.lead ?? null,
        scheduledAt: new Date(input.at),
        durationMins: 60,
        status: input.status ?? "scheduled",
        bufferBeforeMins: input.buffers?.[0],
        bufferAfterMins: input.buffers?.[1],
      })
      .returning();
    const people = [
      ...(input.lead ? [[input.lead, "lead"]] : []),
      ...(input.panel ?? []).map((id) => [id, "interviewer"]),
      ...(input.observers ?? []).map((id) => [id, "observer"]),
    ];
    if (people.length) {
      await db.insert(interviewParticipants).values(
        people.map(([userId, role]) => ({
          workspaceId: fx.workspaceId,
          interviewId: row.id,
          userId,
          role,
        })),
      );
    }
    return row.id;
  }

  beforeAll(async () => {
    fx = await createInterviewFixture();
    other = await createInterviewFixture();
    coordinator = await fx.addMember({ role: "coordinator" });
    interviewer = await fx.addMember({ role: "interviewer" });
    colleague = await fx.addMember({ role: "interviewer" });
    viewer = await fx.addMember({ role: "viewer" });
  });

  afterAll(async () => {
    await other?.cleanup();
    await fx?.cleanup();
  });

  beforeEach(async () => {
    for (const workspaceId of [fx.workspaceId, other.workspaceId]) {
      await db.delete(interviews).where(eq(interviews.workspaceId, workspaceId));
      await db.delete(interviewInvitations).where(eq(interviewInvitations.workspaceId, workspaceId));
      await db.delete(interviewerAvailability).where(eq(interviewerAvailability.workspaceId, workspaceId));
      await db
        .delete(interviewerAvailabilityExceptions)
        .where(eq(interviewerAvailabilityExceptions.workspaceId, workspaceId));
      await db.delete(workspaceSettings).where(eq(workspaceSettings.organizationId, workspaceId));
    }
    for (const id of [coordinator, interviewer, colleague, viewer]) {
      await profile(id, { weeklyAvailability: null, timezone: null });
    }
  });

  it("resolves hours and time zone level by level and says which one is in force", async () => {
    const source = async () => {
      const loaded = await load([interviewer]);
      const person = loaded.people.get(interviewer)!;
      return [loaded.sources.get(interviewer), person.weekly.monday, person.timeZone];
    };

    expect(await source()).toEqual([
      { hours: "default", timeZone: "utc" },
      [{ start: "09:00", end: "17:00" }],
      "UTC",
    ]);

    await settings({ timezone: "America/New_York", schedulingDefaultHours: allWeek("08:00", "12:00") });
    expect(await source()).toEqual([
      { hours: "workspace", timeZone: "workspace" },
      [{ start: "08:00", end: "12:00" }],
      "America/New_York",
    ]);

    await profile(interviewer, { weeklyAvailability: allWeek("10:00", "15:00"), timezone: "Europe/Madrid" });
    expect(await source()).toEqual([
      { hours: "profile", timeZone: "profile" },
      [{ start: "10:00", end: "15:00" }],
      "Europe/Madrid",
    ]);

    const saved = await save(interviewer, { weekly: allWeek("13:00", "14:00"), timeZone: "Asia/Kolkata" });
    expect(await source()).toEqual([
      { hours: "own", timeZone: "own" },
      [{ start: "13:00", end: "14:00" }],
      "Asia/Kolkata",
    ]);
    expect(saved.inheritedHours.source).toBe("profile");
    expect(saved.inheritedZone).toEqual({ timeZone: "Europe/Madrid", source: "profile" });

    // One way: saving interview hours never writes the public profile.
    const [row] = await db.select().from(user).where(eq(user.id, interviewer));
    expect(row.weeklyAvailability?.monday).toEqual([{ start: "10:00", end: "15:00" }]);
    expect(row.timezone).toBe("Europe/Madrid");
  });

  it("feeds the engine wall-clock hours on both sides of a clock change", async () => {
    await save(interviewer, { weekly: allWeek("09:00", "10:00"), timeZone: "Europe/Madrid" });
    await save(colleague, { weekly: allWeek("09:00", "10:00"), timeZone: "America/New_York" });
    const startsOn = async (userId: string, day: string) => {
      const range = { from: new Date(`${day}T00:00:00Z`), to: new Date(`${day}T23:59:00Z`) };
      const { people } = await load([userId], { window: range });
      return computeSlots({
        window: range,
        segments: [
          {
            durationMins: 60,
            bufferBeforeMins: 0,
            bufferAfterMins: 0,
            groups: [{ mode: "all", userIds: [userId], observerIds: [] }],
          },
        ],
        stepMins: 60,
        gridTimeZone: "UTC",
        calendarPolicy: "hold_back",
        people,
        candidateBusy: [],
      }).slots.map((slot) => slot.startsAt.toISOString().slice(11, 16));
    };

    expect(await startsOn(interviewer, "2027-03-27")).toEqual(["08:00"]);
    expect(await startsOn(interviewer, "2027-03-29")).toEqual(["07:00"]);
    expect(await startsOn(colleague, "2027-03-13")).toEqual(["14:00"]);
    expect(await startsOn(colleague, "2027-03-15")).toEqual(["13:00"]);
  });

  it("counts interviews and holds, not observers, cancellations or people who left", async () => {
    const inactive = await fx.addMember({ status: "suspended" });
    await save(interviewer, { timeZone: "Pacific/Auckland", maxPerDay: 2, maxPerWeek: 5 });
    const led = await addInterview({ at: "2027-03-08T12:00:00Z", lead: interviewer, buffers: [10, 20] });
    await addInterview({ at: "2027-03-09T12:00:00Z", lead: colleague, panel: [interviewer], status: "completed" });
    await addInterview({ at: "2027-03-10T12:00:00Z", lead: colleague, observers: [interviewer] });
    await addInterview({ at: "2027-03-11T12:00:00Z", lead: interviewer, status: "canceled" });
    const [invitation] = await db
      .insert(interviewInvitations)
      .values({
        workspaceId: fx.workspaceId,
        applicationId: fx.applicationId,
        candidateId: fx.candidateId,
        jobId: fx.jobId,
        rules: { v: 1 },
        expiresAt: window.to,
      })
      .returning();
    await db.insert(interviewHolds).values({
      workspaceId: fx.workspaceId,
      invitationId: invitation.id,
      userId: interviewer,
      startsAt: new Date("2027-03-12T12:00:00Z"),
      endsAt: new Date("2027-03-12T13:00:00Z"),
    });

    const loaded = await load([interviewer, inactive, "nobody"]);
    expect([...loaded.people.keys()]).toEqual([interviewer]);
    const person = loaded.people.get(interviewer)!;
    expect(person.busy.map((block) => block.start.toISOString()).sort()).toEqual([
      "2027-03-08T12:00:00.000Z",
      "2027-03-09T12:00:00.000Z",
      "2027-03-12T12:00:00.000Z",
    ]);
    expect(person.busy).toContainEqual(expect.objectContaining({ bufferBeforeMins: 10, bufferAfterMins: 20 }));
    // 12:00 UTC is already the next day in Auckland.
    // A held time counts toward the limits too, or it could become unbookable.
    expect(Object.fromEntries(person.perDay)).toEqual({ "2027-03-09": 1, "2027-03-10": 1, "2027-03-13": 1 });
    expect(Object.fromEntries(person.perWeek)).toEqual({ "2027-03-08": 3 });
    expect([person.maxPerDay, person.maxPerWeek]).toEqual([2, 5]);
    expect(person.calendar).toEqual({ status: "not_connected" });

    const rebooking = await load([interviewer], {
      excludeInterviewId: led,
      excludeInvitationId: invitation.id,
    });
    expect(rebooking.people.get(interviewer)!.busy).toHaveLength(1);
  });

  it("asks the calendar reader about everyone, who leaves refusals to the account reader", async () => {
    await db.insert(interviewerAvailability).values({
      workspaceId: fx.workspaceId,
      userId: colleague,
      checkExternal: false,
    });
    const external = vi.fn(async () => new Map([[interviewer, { status: "ok" as const, busy: [] }]]));
    const { people } = await load([interviewer, colleague], { externalCalendars: external });
    expect(external).toHaveBeenCalledWith(
      expect.objectContaining({ userIds: expect.arrayContaining([interviewer, colleague]) }),
    );
    expect(people.get(interviewer)!.calendar.status).toBe("ok");
    expect(people.get(colleague)!.calendar.status).toBe("not_connected");
  });

  it("uses the same number of queries for 2 and for 20 people", async () => {
    const ids = [interviewer, colleague];
    while (ids.length < 20) ids.push(await fx.addMember());
    const count = async (userIds: string[]) => {
      let queries = 0;
      const database = {
        select: ((...args: Parameters<typeof db.select>) => {
          queries += 1;
          return db.select(...args);
        }) as typeof db.select,
      };
      const loaded = await load(userIds, { database });
      expect(loaded.people.size).toBe(userIds.length);
      return queries;
    };
    // The last two look for calendar feeds and connected calendar accounts, once for everyone.
    expect(await count(ids.slice(0, 2))).toBe(7);
    expect(await count(ids)).toBe(7);
    await expect(load([...ids, "one-more"])).rejects.toThrow(RangeError);
  });

  describe("permissions", () => {
    const refused = { code: "forbidden" };

    it.each([
      ["interviewer on themselves", () => interviewer, () => interviewer, true],
      ["coordinator on themselves", () => coordinator, () => coordinator, true],
      ["coordinator on a colleague", () => coordinator, () => interviewer, true],
      ["owner on a colleague", () => fx.userId, () => interviewer, true],
      ["interviewer on a colleague", () => interviewer, () => colleague, false],
      ["viewer on themselves", () => viewer, () => viewer, false],
      ["viewer on a colleague", () => viewer, () => interviewer, false],
      ["another workspace's owner", () => other.userId, () => interviewer, false],
    ])("%s", async (_, actor, target, allowed) => {
      const input = { version: "", timeZone: null, weekly: null, maxPerDay: 3, maxPerWeek: null, exceptions: [] };
      const write = () => saveAvailability(as(actor()), target(), input, { now: NOW });
      if (allowed) {
        await expect(read(target(), actor())).resolves.toMatchObject({ userId: target() });
        // Past the permission check, refused only for the made-up version.
        await expect(write()).rejects.toMatchObject({ code: "conflict" });
      } else {
        await expect(read(target(), actor())).rejects.toMatchObject(refused);
        await expect(write()).rejects.toMatchObject(refused);
      }
    });

    it("does not reach members of another workspace or inactive ones", async () => {
      await expect(read(other.userId, fx.userId)).rejects.toMatchObject({ code: "not_found" });
      const gone = await fx.addMember({ status: "inactive" });
      await expect(read(gone, coordinator)).rejects.toMatchObject({ code: "not_found" });
      await expect(read(gone)).rejects.toBeInstanceOf(AvailabilityError);
    });

    it("leaves the workspace default to settings:edit", async () => {
      for (const actor of [coordinator, interviewer, viewer, other.userId]) {
        await expect(getDefaultHours(as(actor))).rejects.toMatchObject(refused);
        await expect(saveDefaultHours(as(actor), { version: "", weekly: null })).rejects.toMatchObject(refused);
      }
      const current = await getDefaultHours(as(fx.userId));
      expect(current.weekly).toBeNull();
      const saved = await saveDefaultHours(as(fx.userId), {
        version: current.version,
        weekly: allWeek("07:00", "08:00"),
      });
      expect(saved.weekly?.monday).toEqual([{ start: "07:00", end: "08:00" }]);
      await expect(
        saveDefaultHours(as(fx.userId), { version: current.version, weekly: null }),
      ).rejects.toMatchObject({ code: "conflict" });
      expect((await getDefaultHours(as(other.userId, other.workspaceId))).weekly).toBeNull();
    });
  });

  it("saves time off, keeps its note away from the engine and drops past entries", async () => {
    const off = {
      dateFrom: "2027-03-08",
      dateTo: "2027-03-09",
      kind: "off" as const,
      startMinute: null,
      endMinute: null,
      note: "  Synthetic leave  ",
    };
    await db.insert(interviewerAvailabilityExceptions).values({
      workspaceId: fx.workspaceId,
      userId: interviewer,
      dateFrom: "2027-01-01",
      dateTo: "2027-01-02",
      kind: "off",
    });
    const view = await save(interviewer, { exceptions: [off] }, coordinator);
    expect(view.stored.exceptions).toEqual([{ ...off, note: "Synthetic leave" }]);
    expect(await db.$count(interviewerAvailabilityExceptions, eq(interviewerAvailabilityExceptions.userId, interviewer))).toBe(1);
    const { people } = await load([interviewer]);
    expect(people.get(interviewer)!.exceptions).toHaveLength(1);
    expect(JSON.stringify([...people])).not.toContain("Synthetic leave");

    const audit = await db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.workspaceId, fx.workspaceId), eq(auditLogs.action, "interview_availability.updated")));
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorId: coordinator, resourceId: interviewer });
    expect(JSON.stringify(audit)).not.toContain("Synthetic leave");
  });

  it("lets only one of two concurrent saves win", async () => {
    for (let round = 0; round < 2; round += 1) {
      const current = await read(interviewer);
      const write = (maxPerDay: number) =>
        saveAvailability(
          as(interviewer),
          interviewer,
          { ...current.stored, version: current.version, maxPerDay },
          { now: NOW },
        );
      const results = await Promise.allSettled([write(round * 2 + 1), write(round * 2 + 2)]);
      expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
    }
  });

  it("keeps a person's hours per workspace", async () => {
    await db.insert(member).values({
      id: randomUUID(),
      organizationId: other.workspaceId,
      userId: interviewer,
      role: "interviewer",
      createdAt: new Date(),
    });
    try {
      await save(interviewer, {
        weekly: allWeek("06:00", "07:00"),
        maxPerDay: 1,
        exceptions: [
          { dateFrom: "2027-03-08", dateTo: "2027-03-08", kind: "off", startMinute: null, endMinute: null, note: "here only" },
        ],
      });
      await addInterview({ at: "2027-03-08T12:00:00Z", lead: interviewer });

      const there = await read(interviewer, interviewer, other.workspaceId);
      expect(there.stored).toEqual({
        timeZone: null,
        weekly: null,
        maxPerDay: null,
        maxPerWeek: null,
        exceptions: [],
        checkExternal: true,
      });
      const { people } = await load([interviewer], { workspaceId: other.workspaceId });
      expect(people.get(interviewer)!.busy).toEqual([]);
      expect(people.get(interviewer)!.maxPerDay).toBe(4);

      // Removal from one workspace leaves the other's data.
      await saveAvailability(
        as(interviewer, other.workspaceId),
        interviewer,
        { ...there.stored, version: there.version, maxPerDay: 2 },
        { now: NOW },
      );
      await deleteMemberAvailability(db, fx.workspaceId, interviewer);
      expect((await read(interviewer)).stored.exceptions).toEqual([]);
      expect((await read(interviewer)).stored.maxPerDay).toBeNull();
      expect((await read(interviewer, interviewer, other.workspaceId)).stored.maxPerDay).toBe(2);
    } finally {
      await db
        .delete(member)
        .where(and(eq(member.organizationId, other.workspaceId), eq(member.userId, interviewer)));
    }
  });

  it("previews bookable spans from what is saved and leaves interviews alone", async () => {
    const id = await addInterview({ at: "2027-03-02T10:00:00Z", lead: interviewer });
    const [before] = await db.select().from(interviews).where(eq(interviews.id, id));
    const view = await save(interviewer, { weekly: allWeek("09:00", "12:00") });
    // A day's notice; the interview at 10:00 and the 15 minute buffer split the morning.
    expect(view.preview.slice(0, 2)).toEqual([
      { startsAt: "2027-03-02T09:00:00.000Z", endsAt: "2027-03-02T09:45:00.000Z" },
      { startsAt: "2027-03-02T11:00:00.000Z", endsAt: "2027-03-02T11:45:00.000Z" },
    ]);
    const [after] = await db.select().from(interviews).where(eq(interviews.id, id));
    expect(after).toEqual(before);
  });
});
