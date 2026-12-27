import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  candidates,
  db,
  interviewInvitations,
  interviews,
  jobs,
  rateLimitBuckets,
  workspaceSettings,
} from "@harly/db";

import { createInterviewFixture, type InterviewFixture } from "@/features/interviews/test-fixture";
import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

type Mail = { to: string; subject: string };

const sent = vi.hoisted(() => [] as unknown[]);

vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined }),
}));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
vi.mock("@/lib/email", async (importOriginal) => {
  const send = async (_workspaceId: string, options: unknown) => {
    sent.push(options);
    return { messageId: `<${sent.length}-${Date.now()}@example.test>`, from: "Team <team@example.test>", text: "" };
  };
  return {
    ...(await importOriginal<typeof import("@/lib/email")>()),
    sendWorkspaceEmail: send,
    getWorkspaceEmailSender: async (workspaceId: string) => ({ send: (options: unknown) => send(workspaceId, options) }),
  };
});
vi.mock("@/server/webhooks/emit", () => ({ emitWebhookEvent: vi.fn(async () => undefined) }));
vi.mock("@/server/events/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/events/emit")>()),
  publishPersistedDomainEvents: vi.fn(async () => undefined),
}));

import { createInvitation, revokeInvitation } from "./invitations";
import {
  bookPortalSlot,
  cancelPortalSlot,
  listPortalBookings,
  loadPortalInvitation,
  reschedulePortalSlot,
  sendPortalNoTimesNote,
  type PortalScope,
} from "./portal";
import { bookSlot, cancelSlot, loadPublicInvitation, rescheduleSlot } from "./public";
import { invitationToken } from "./token";

describe.skipIf(!runPipelineIntegration)("choosing an interview time from the portal (database)", { timeout: 60_000 }, () => {
  let fx: InterviewFixture;
  let other: InterviewFixture;
  let ana: string;

  const ctx = () => ({ workspaceId: fx.workspaceId, actorUserId: fx.userId });

  async function invite(over: Record<string, unknown> = {}) {
    const { applicationId, candidateId } = await fx.addApplication({ stageId: fx.stages.interview!.id });
    const rules = {
      v: 1 as const,
      type: "technical",
      mode: "video",
      durationMins: 60,
      minNoticeMins: 24 * 60,
      horizonDays: 14,
      groups: [{ mode: "all", userIds: [ana] }],
      ...over,
    };
    const { invitation } = await createInvitation(ctx(), { applicationId, rules, sendEmail: false });
    const scope: PortalScope = { workspaceId: fx.workspaceId, candidateId };
    return { id: invitation.id, applicationId, candidateId, scope, token: invitationToken(invitation.id, 1) };
  }
  type Invite = Awaited<ReturnType<typeof invite>>;

  /** The limits are exercised by one test; the others must not trip them. */
  const unlimit = (id = "") =>
    // This link's counters and this "origin": other files keep theirs.
    db.execute(
      sql`delete from "rate_limit_buckets" where "key" like 'portal:schedule-%' and ("key" like ${`%${id || "none"}%`} or "key" !~ '[0-9a-f]{8}-[0-9a-f]{4}-')`,
    );

  async function view(invitation: Invite) {
    await unlimit();
    return loadPortalInvitation(invitation.scope, invitation.id);
  }
  async function times(invitation: Invite) {
    const state = await view(invitation);
    if (state.state !== "open") throw new Error(state.state);
    return state.slots;
  }
  async function booked(over: Record<string, unknown> = {}) {
    const invitation = await invite(over);
    const slots = await times(invitation);
    await unlimit();
    expect(await bookPortalSlot(invitation.scope, invitation.id, { startsAt: slots[0]!, timeZone: "Europe/Madrid" })).toEqual({
      status: "booked",
    });
    const state = await view(invitation);
    if (state.state !== "booked") throw new Error(state.state);
    return {
      ...invitation,
      seen: { interviewId: state.interviewId, startsAt: state.startsAt },
      moves: state.change.slots,
    };
  }

  const rows = () => db.select().from(interviews).where(eq(interviews.workspaceId, fx.workspaceId));
  const invitationRow = async (id: string) =>
    (await db.select().from(interviewInvitations).where(eq(interviewInvitations.id, id)))[0]!;
  const candidateMail = () => (sent as Mail[]).filter((mail) => mail.to.startsWith("candidate-"));
  const zone = { timeZone: "Europe/Madrid" };

  beforeEach(async () => {
    sent.length = 0;
    fx = await createInterviewFixture();
    other = await createInterviewFixture();
    ana = await fx.addMember();
  });
  afterEach(async () => {
    await fx.cleanup();
    await other.cleanup();
  });

  it("lists what is theirs to choose and then to change", async () => {
    const invitation = await invite();
    expect(await listPortalBookings(invitation.scope, [invitation.applicationId])).toEqual([
      expect.objectContaining({ state: "open", invitationId: invitation.id }),
    ]);
    await unlimit();
    const [startsAt] = await times(invitation);
    await bookPortalSlot(invitation.scope, invitation.id, { startsAt: startsAt!, ...zone });
    const [row] = await rows();
    expect(await listPortalBookings(invitation.scope, [invitation.applicationId])).toEqual([
      { invitationId: invitation.id, applicationId: invitation.applicationId, state: "booked", interviewId: row!.id, reschedule: "ok", cancel: "ok" },
    ]);
    expect(row).toMatchObject({ source: "self_booked", status: "scheduled" });
  });

  it("answers another candidate and another workspace as if it did not exist, and changes nothing", async () => {
    const mine = await booked();
    const open = await invite();
    const openSlots = await times(open);
    const stranger = await invite();
    const foreign: PortalScope = { workspaceId: other.workspaceId, candidateId: open.candidateId };
    const before = { interviews: await rows(), open: await invitationRow(open.id), mine: await invitationRow(mine.id) };
    sent.length = 0;

    for (const scope of [stranger.scope, foreign]) {
      await unlimit();
      expect(await listPortalBookings(scope, [open.applicationId, mine.applicationId])).toEqual([]);
      expect(await loadPortalInvitation(scope, open.id)).toEqual({ state: "closed" });
      expect(await loadPortalInvitation(scope, mine.id)).toEqual({ state: "closed" });
      expect(await bookPortalSlot(scope, open.id, { startsAt: openSlots[0]!, ...zone })).toEqual({ status: "closed" });
      expect(await sendPortalNoTimesNote(scope, open.id, "hello")).toEqual({ status: "closed" });
      expect(
        await reschedulePortalSlot(scope, mine.id, { ...mine.seen, to: mine.moves.at(-1)!, reason: "", ...zone }),
      ).toEqual({ status: "closed" });
      expect(await cancelPortalSlot(scope, mine.id, { ...mine.seen, reason: "" })).toEqual({ status: "closed" });
    }
    await unlimit();
    expect(await loadPortalInvitation(open.scope, "not-an-id")).toEqual({ state: "closed" });
    // The right person with someone else's interview in the request.
    expect(await cancelPortalSlot(open.scope, open.id, { ...mine.seen, reason: "" })).toEqual({ status: "closed" });

    expect(await rows()).toEqual(before.interviews);
    expect(await invitationRow(open.id)).toEqual(before.open);
    expect(await invitationRow(mine.id)).toEqual(before.mine);
    expect(sent).toEqual([]);
  });

  it("books once when the link and the portal confirm together, and says so to the one that lost", async () => {
    const same = await invite();
    const slots = await times(same);
    await unlimit();
    const together = await Promise.all([
      bookPortalSlot(same.scope, same.id, { startsAt: slots[0]!, ...zone }),
      bookSlot(same.token, { startsAt: slots[0]!, ...zone }),
    ]);
    expect(together).toEqual([{ status: "booked" }, { status: "booked" }]);
    expect(await rows()).toHaveLength(1);
    expect(candidateMail()).toHaveLength(1);

    sent.length = 0;
    const different = await invite();
    const free = await times(different);
    await unlimit();
    const results = await Promise.all([
      bookPortalSlot(different.scope, different.id, { startsAt: free.at(-1)!, ...zone }),
      bookSlot(different.token, { startsAt: free.at(-2)!, ...zone }),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual(["booked", "changed"]);
    expect(await rows()).toHaveLength(2);
    expect(candidateMail()).toHaveLength(1);
    // And later, from a page that was left open.
    await unlimit();
    expect(await bookSlot(different.token, { startsAt: free.at(-3)!, ...zone })).toEqual({ status: "changed" });
    expect(candidateMail()).toHaveLength(1);
  });

  it("moves once when both doors move it, and cancels once when both cancel", async () => {
    const booking = await booked();
    sent.length = 0;
    await unlimit();
    const moves = await Promise.all([
      reschedulePortalSlot(booking.scope, booking.id, { ...booking.seen, to: booking.moves.at(-1)!, reason: "", ...zone }),
      rescheduleSlot(booking.token, { ...booking.seen, to: booking.moves.at(-2)!, reason: "", ...zone }),
    ]);
    expect(moves.map((result) => result.status).sort()).toEqual(["changed", "moved"]);
    expect((await invitationRow(booking.id)).rescheduleCount).toBe(1);
    expect(candidateMail()).toHaveLength(1);

    const [row] = await rows();
    const seen = { interviewId: row!.id, startsAt: row!.scheduledAt.toISOString() };
    sent.length = 0;
    await unlimit();
    const cancels = await Promise.all([
      cancelPortalSlot(booking.scope, booking.id, { ...seen, reason: "" }),
      cancelSlot(booking.token, { ...seen, reason: "" }),
    ]);
    expect(cancels).toEqual([{ status: "cancelled" }, { status: "cancelled" }]);
    expect((await rows()).map((made) => made.status)).toEqual(["canceled"]);
    expect((await invitationRow(booking.id)).rescheduleCount).toBe(2);
    expect(candidateMail()).toHaveLength(1);
  });

  it("tells the portal when the link already cancelled what it wants to move", async () => {
    const booking = await booked();
    await unlimit();
    expect(await cancelSlot(booking.token, { ...booking.seen, reason: "" })).toEqual({ status: "cancelled" });
    sent.length = 0;
    expect(
      await reschedulePortalSlot(booking.scope, booking.id, { ...booking.seen, to: booking.moves.at(-1)!, reason: "", ...zone }),
    ).toEqual({ status: "closed" });
    expect(await view(booking)).toMatchObject({ state: "open", cancelled: true });
    expect(sent).toEqual([]);
  });

  it("keeps the invitation's own rules", async () => {
    const booking = await booked({ candidateCanCancel: false, changeCutoffMins: 60 });
    expect(await listPortalBookings(booking.scope, [booking.applicationId])).toMatchObject([
      { reschedule: "ok", cancel: "not_allowed" },
    ]);
    await unlimit();
    expect(await cancelPortalSlot(booking.scope, booking.id, { ...booking.seen, reason: "" })).toEqual({
      status: "not_allowed",
    });
    const late = new Date(Date.parse(booking.seen.startsAt) - 30 * 60_000);
    expect(
      await reschedulePortalSlot(
        booking.scope,
        booking.id,
        { ...booking.seen, to: booking.moves.at(-1)!, reason: "", ...zone },
        { now: late },
      ),
    ).toEqual({ status: "too_late" });
    expect((await rows())[0]).toMatchObject({ status: "scheduled" });
    expect((await rows())[0]!.scheduledAt.toISOString()).toBe(booking.seen.startsAt);
  });

  it("counts against the same limit as the link, which strangers cannot use up", async () => {
    const invitation = await invite();
    const stranger = await invite();
    const key = `portal:schedule-write:${invitation.id}:t0`;
    const counted = async () =>
      (await db.select().from(rateLimitBuckets).where(eq(rateLimitBuckets.key, key)))[0]?.count ?? 0;
    await unlimit();
    await sendPortalNoTimesNote(stranger.scope, invitation.id, "x");
    expect(await counted()).toBe(0);
    expect(await sendPortalNoTimesNote(invitation.scope, invitation.id, "mornings")).toEqual({ status: "sent" });
    expect(await counted()).toBe(1);

    // All ten of the hour used, through either door.
    await db.update(rateLimitBuckets).set({ count: 10 }).where(eq(rateLimitBuckets.key, key));
    expect(await sendPortalNoTimesNote(invitation.scope, invitation.id, "x")).toEqual({ status: "rate_limited" });
    expect(await bookSlot(invitation.token, { startsAt: new Date().toISOString(), ...zone })).toEqual({
      status: "rate_limited",
    });
  });

  it("is closed once the team revokes it, the job closes or the person is anonymized", async () => {
    const revoked = await invite();
    await revokeInvitation(ctx(), revoked.id);
    expect(await view(revoked)).toEqual({ state: "closed" });
    expect(await listPortalBookings(revoked.scope, [revoked.applicationId])).toEqual([]);

    const gone = await invite();
    await db.update(candidates).set({ anonymizedAt: new Date() }).where(eq(candidates.id, gone.candidateId));
    expect(await view(gone)).toEqual({ state: "closed" });
    expect(await listPortalBookings(gone.scope, [gone.applicationId])).toEqual([]);

    const closed = await invite();
    const [slot] = await times(closed);
    await db.update(jobs).set({ status: "closed" }).where(eq(jobs.id, fx.jobId));
    await unlimit();
    expect(await bookPortalSlot(closed.scope, closed.id, { startsAt: slot!, ...zone })).toEqual({ status: "closed" });
    expect(await rows()).toEqual([]);
  });

  it("names interviewers only where the workspace shows the hiring team", async () => {
    const invitation = await invite();
    const hidden = await view(invitation);
    expect(hidden.state === "open" && hidden.header.interviewers).toEqual([]);
    await db
      .insert(workspaceSettings)
      .values({ organizationId: fx.workspaceId, portalShowHiringTeam: true })
      .onConflictDoUpdate({ target: workspaceSettings.organizationId, set: { portalShowHiringTeam: true } });
    const shown = await view(invitation);
    expect(shown.state === "open" && shown.header.interviewers).toHaveLength(1);
    // The link is as before: its own rule decides.
    await unlimit();
    const link = await loadPublicInvitation(invitation.token);
    expect(link.state === "open" && link.header.interviewers).toHaveLength(1);
  });
});
