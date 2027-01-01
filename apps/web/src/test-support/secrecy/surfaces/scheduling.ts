import { defineSurface, type Surface } from "../surface";
import type { World } from "../worlds";

import { isInvitationMail } from "./side-effects";

/** The booking link: the page, its times, what pressing its buttons does and the mail that follows. */

/** The limits count per origin, which every world of the run shares. */
export async function forgetRateLimits() {
  const { sql } = await import("drizzle-orm");
  const { db } = await import("@harly/db");
  // Only the shared visitor's: the counters of single links belong to other tests.
  await db.execute(sql`
    delete from "rate_limit_buckets"
    where "key" like 'portal:schedule-%' and "key" !~ '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-'
  `);
}

const page = async (token: string) =>
  (await import("@/app/schedule/[token]/page")).default({ params: Promise.resolve({ token }) });

async function invitations(world: World) {
  const { asc, eq } = await import("drizzle-orm");
  const { db, interviewInvitations } = await import("@harly/db");
  return db
    .select({
      status: interviewInvitations.status,
      moves: interviewInvitations.rescheduleCount,
      note: interviewInvitations.candidateNote,
      zone: interviewInvitations.candidateTimeZone,
    })
    .from(interviewInvitations)
    .where(eq(interviewInvitations.workspaceId, world.workspaceId))
    .orderBy(asc(interviewInvitations.createdAt));
}

const key = (mail: unknown) => (mail as { idempotencyKey?: string }).idempotencyKey;

export const invitationEmailSurface = defineSurface({
  name: "booking invitation email",
  covers: { emails: ["interview.invitation"] },
  reveals: "after",
  observe: async (world) => (await world.deliver()).filter(isInvitationMail),
});

/** What the cron jobs do to a candidate's invitations without anyone asking. */
const upkeepSurface = defineSurface({
  name: "invitation reminders, expiry and unfinished bookings",
  covers: { emails: ["interview.invitation", "interview.scheduled", "interview.link.ready"] },
  reveals: "after",
  acts: true,
  observe: async (world) => {
    await forgetRateLimits();
    const { and, eq } = await import("drizzle-orm");
    const { db, interviewInvitations, interviews, notifications } = await import("@harly/db");
    const { completeBookingEffects, sendLinkReadyEmails } = await import("@/features/interviews/effects-sweep");
    const { expireInvitations, remindUnbookedInvitations } = await import("@/features/scheduling/upkeep");
    const only = { workspaceId: world.workspaceId };
    const mine = eq(interviewInvitations.workspaceId, world.workspaceId);
    const earlier = new Set((await world.deliver()).map(key));
    const fresh = async () => (await world.deliver()).filter((mail) => !earlier.has(key(mail)));

    const open = await db.select().from(interviewInvitations).where(and(mine, eq(interviewInvitations.status, "open")));
    const reminded = await remindUnbookedInvitations({ only });
    const effects = await completeBookingEffects({ only });
    // The provider makes the link after that confirmation has gone.
    await fresh();
    await db
      .update(interviews)
      .set({ meetLink: "https://meet.example.test/room", jitsiRoom: "room" })
      .where(and(eq(interviews.id, world.ids.interview), eq(interviews.status, "scheduled")));
    await db.update(interviews).set({ source: "self_booked" }).where(eq(interviews.id, world.ids.interview));
    const linkReady = await sendLinkReadyEmails({ only });
    const mail = await fresh();

    const expired = await expireInvitations({ only, now: new Date(Date.now() + 11 * 86_400_000) });
    const seen = await page(world.bookingToken);
    const told = (
      await db.select({ type: notifications.type }).from(notifications).where(eq(notifications.workspaceId, world.workspaceId))
    ).filter((notice) => notice.type === "interview.invitation_expired");
    // The surfaces after this one find the link as it was.
    for (const invitation of open) {
      await db
        .update(interviewInvitations)
        .set({ status: "open" })
        .where(and(eq(interviewInvitations.id, invitation.id), eq(interviewInvitations.status, "expired")));
    }
    return { reminded, effects, linkReady, mail, expired, seen, told };
  },
});

/** What is on file and what left because of one press on a booked interview. */
async function booking(world: World, act: (seen: { interviewId: string; startsAt: string }) => Promise<unknown>) {
  await forgetRateLimits();
  const { asc, eq } = await import("drizzle-orm");
  const { db, interviews } = await import("@harly/db");
  const [interview] = await db.select().from(interviews).where(eq(interviews.id, world.ids.interview));
  const earlier = new Set((await world.deliver()).map(key));
  const result = await act({ interviewId: interview!.id, startsAt: interview!.scheduledAt.toISOString() });
  return {
    result,
    after: await page(world.bookedToken),
    invitations: await invitations(world),
    interviews: await db
      .select({ scheduledAt: interviews.scheduledAt, status: interviews.status })
      .from(interviews)
      .where(eq(interviews.workspaceId, world.workspaceId))
      // A cancelled interview and a new one can share a time: the rest of what is
      // compared decides, or the two twins come out in any order.
      .orderBy(asc(interviews.scheduledAt), asc(interviews.status)),
    mail: (await world.deliver()).filter((mail) => !earlier.has(key(mail))),
  };
}

/** The portal's own door to the same two invitations, named by id and signed for by the session. */
async function portalInvitations(world: World) {
  const id = (label: string) => [...world.labels].find(([, name]) => name === `${label} invitation`)![0];
  return { open: id("open"), used: id("used") };
}

const portalActions = () => import("@/features/portal/booking-actions");

const portalSurfaces: Surface[] = [
  defineSurface({
    name: "portal interview picker",
    covers: { actions: ["portal/booking-actions#loadPortalInvitationAction"] },
    reveals: "after",
    observe: async (world) => {
      await forgetRateLimits();
      const { loadPortalInvitationAction } = await portalActions();
      const { open, used } = await portalInvitations(world);
      return [await loadPortalInvitationAction(open), await loadPortalInvitationAction(used)];
    },
  }),
  defineSurface({
    name: "portal: asking for other times",
    covers: { actions: ["portal/booking-actions#sendPortalNoTimesNoteAction"] },
    reveals: "after",
    acts: true,
    observe: async (world) => {
      await forgetRateLimits();
      const { sendPortalNoTimesNoteAction } = await portalActions();
      return {
        result: await sendPortalNoTimesNoteAction((await portalInvitations(world)).open, "Mornings"),
        stored: await invitations(world),
      };
    },
  }),
  defineSurface({
    name: "portal: booking a time",
    covers: { actions: ["portal/booking-actions#bookPortalSlotAction"] },
    reveals: "after",
    acts: true,
    observe: async (world) => {
      await forgetRateLimits();
      const { bookPortalSlotAction, loadPortalInvitationAction } = await portalActions();
      const { open } = await portalInvitations(world);
      const seen = await loadPortalInvitationAction(open);
      const startsAt =
        seen.state === "open" ? seen.slots.at(-1)! : new Date(Date.now() + 3 * 86_400_000).toISOString();
      const earlier = new Set((await world.deliver()).map(key));
      return {
        result: await bookPortalSlotAction(open, { startsAt, timeZone: "Europe/Madrid" }),
        after: await loadPortalInvitationAction(open),
        invitations: await invitations(world),
        mail: (await world.deliver()).filter((mail) => !earlier.has(key(mail))),
      };
    },
  }),
  defineSurface({
    name: "portal: moving a booked interview",
    covers: { actions: ["portal/booking-actions#reschedulePortalSlotAction"] },
    reveals: "after",
    acts: true,
    observe: async (world) => {
      await forgetRateLimits();
      const { loadPortalInvitationAction, reschedulePortalSlotAction } = await portalActions();
      const { used } = await portalInvitations(world);
      const seen = await loadPortalInvitationAction(used);
      const offered = seen.state === "booked" ? seen.change.slots : [];
      const to = offered.at(-2) ?? new Date(Date.now() + 4 * 86_400_000).toISOString();
      return booking(world, (held) =>
        reschedulePortalSlotAction(used, { ...held, to, timeZone: "Europe/Madrid", reason: "" }),
      );
    },
  }),
  defineSurface({
    name: "portal: cancelling a booked interview",
    covers: { actions: ["portal/booking-actions#cancelPortalSlotAction"] },
    reveals: "after",
    acts: true,
    observe: async (world) => {
      const { cancelPortalSlotAction } = await portalActions();
      const { used } = await portalInvitations(world);
      return booking(world, (held) => cancelPortalSlotAction(used, { ...held, reason: "" }));
    },
  }),
];

export const schedulingSurfaces: Surface[] = [
  upkeepSurface,
  defineSurface({
    name: "booking page and its times",
    covers: { routes: ["schedule/[token]/page.tsx"] },
    reveals: "after",
    observe: async (world) => {
      await forgetRateLimits();
      return [await page(world.bookingToken), await page(world.bookedToken)];
    },
  }),
  defineSurface({
    // The open link above must also lose the held time, rejected or not.
    name: "a link that offers held times",
    covers: {},
    reveals: "after",
    observe: async (world) => {
      await forgetRateLimits();
      const { loadPublicInvitation } = await import("@/features/scheduling/public");
      return [await loadPublicInvitation(world.offeredToken), await loadPublicInvitation(world.bookingToken)];
    },
  }),
  defineSurface({
    name: "asking for other times",
    covers: { actions: ["app/schedule/[token]/actions#sendNoTimesNoteAction"] },
    reveals: "after",
    acts: true,
    observe: async (world) => {
      await forgetRateLimits();
      const { sendNoTimesNoteAction } = await import("@/app/schedule/[token]/actions");
      return {
        result: await sendNoTimesNoteAction(world.bookingToken, "Only afternoons"),
        stored: await invitations(world),
      };
    },
  }),
  defineSurface({
    name: "booking a time",
    covers: { actions: ["app/schedule/[token]/actions#bookSlotAction"] },
    reveals: "after",
    acts: true,
    observe: async (world) => {
      await forgetRateLimits();
      const { and, asc, eq } = await import("drizzle-orm");
      const { candidatePortalNotifications, db, interviews } = await import("@harly/db");
      const { portalNotificationIsVisible } = await import("@/features/portal/rejection-visibility");
      const { loadPublicInvitation } = await import("@/features/scheduling/public");
      const { bookSlotAction } = await import("@/app/schedule/[token]/actions");
      const seen = await loadPublicInvitation(world.bookingToken);
      // A closed link is still pressed, with a time the page no longer offers.
      const startsAt =
        seen.state === "open" ? seen.slots[0]! : new Date(Date.now() + 3 * 86_400_000).toISOString();
      // Only what pressing the button sends: earlier surfaces queue mail too.
      const earlier = new Set((await world.deliver()).map(key));
      const result = await bookSlotAction(world.bookingToken, { startsAt, timeZone: "Europe/Madrid" });
      return {
        result,
        after: await page(world.bookingToken),
        invitations: await invitations(world),
        interviews: await db
          .select({ scheduledAt: interviews.scheduledAt, status: interviews.status, source: interviews.source })
          .from(interviews)
          .where(eq(interviews.workspaceId, world.workspaceId))
          .orderBy(asc(interviews.scheduledAt), asc(interviews.status), asc(interviews.source)),
        notices: await db
          .select({ type: candidatePortalNotifications.type })
          .from(candidatePortalNotifications)
          // Only what the portal would show: a held rejection's notice is dated ahead.
          .where(and(eq(candidatePortalNotifications.workspaceId, world.workspaceId), portalNotificationIsVisible()))
          .orderBy(asc(candidatePortalNotifications.createdAt)),
        mail: (await world.deliver()).filter((mail) => !earlier.has(key(mail))),
      };
    },
  }),
  defineSurface({
    name: "moving a booked interview",
    covers: { actions: ["app/schedule/[token]/actions#rescheduleSlotAction"] },
    reveals: "after",
    acts: true,
    observe: async (world) => {
      const { loadPublicInvitation } = await import("@/features/scheduling/public");
      const { rescheduleSlotAction } = await import("@/app/schedule/[token]/actions");
      await forgetRateLimits();
      const seen = await loadPublicInvitation(world.bookedToken);
      const offered = seen.state === "booked" ? seen.change.slots : [];
      // A closed link is still pressed, with a time the page no longer offers.
      const to = offered.at(-1) ?? new Date(Date.now() + 3 * 86_400_000).toISOString();
      return {
        offered,
        ...(await booking(world, (held) =>
          rescheduleSlotAction(world.bookedToken, { ...held, to, timeZone: "America/New_York", reason: "Dentist" }),
        )),
      };
    },
  }),
  defineSurface({
    name: "asking the team for a change",
    covers: { actions: ["app/schedule/[token]/actions#askForChangeAction"] },
    reveals: "after",
    acts: true,
    observe: async (world) => {
      const { askForChangeAction } = await import("@/app/schedule/[token]/actions");
      return booking(world, (held) => askForChangeAction(world.bookedToken, { ...held, note: "Friday?" }));
    },
  }),
  defineSurface({
    name: "cancelling and booking again",
    covers: { actions: ["app/schedule/[token]/actions#cancelSlotAction"] },
    reveals: "after",
    acts: true,
    observe: async (world) => {
      const { bookSlotAction, cancelSlotAction } = await import("@/app/schedule/[token]/actions");
      const { loadPublicInvitation } = await import("@/features/scheduling/public");
      const canceled = await booking(world, (held) => cancelSlotAction(world.bookedToken, { ...held, reason: "Not now" }));
      await forgetRateLimits();
      const seen = await loadPublicInvitation(world.bookedToken);
      const startsAt = seen.state === "open" ? seen.slots.at(-1)! : new Date(Date.now() + 3 * 86_400_000).toISOString();
      const earlier = new Set((await world.deliver()).map(key));
      return {
        canceled,
        rebooked: await bookSlotAction(world.bookedToken, { startsAt, timeZone: "Europe/Madrid" }),
        page: await page(world.bookedToken),
        mail: (await world.deliver()).filter((mail) => !earlier.has(key(mail))),
      };
    },
  }),
  // Last: they act on what the link's surfaces left behind.
  ...portalSurfaces,
];
