import { defineSurface, type Surface } from "../surface";
import type { World } from "../worlds";

import { isInvitationMail } from "./side-effects";

/** The booking link: the page, its times, what pressing its buttons does and the mail that follows. */

/** The limits count per origin, which every world of the run shares. */
async function forgetRateLimits() {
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

export const schedulingSurfaces: Surface[] = [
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
          .orderBy(asc(interviews.scheduledAt)),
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
];
