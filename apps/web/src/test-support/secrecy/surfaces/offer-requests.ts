import { defineSurface, type Surface } from "../surface";
import type { World } from "../worlds";

const PRIVATE = { note: "Could we talk about it?", typedName: "Casey Doe", answer: "We will call you." };

/**
 * Everything around a request about an offer: asking, the team answering, and
 * what the portal, the email and the export show. A rejection with a delayed
 * email is refused while an offer is out, but the rows are set to every state a
 * request can be made in, so no path depends on that.
 */
async function roundTrip(world: World) {
  const { and, eq, like } = await import("drizzle-orm");
  const { activityEvents, candidatePortalNotifications, candidateRequests, db, emailOutbox, mailThreads, offers } =
    await import("@harly/db");
  const { createOfferRequestAction } = await import("@/features/portal/request-actions");
  const { loadPortalOfferRequests } = await import("@/features/portal/requests");
  const { answerOfferRequest } = await import("@/features/candidate-requests/staff");
  const { GET } = await import("@/app/api/portal/privacy/export/route");
  const { listCandidatePortalNotifications } = await import("@/features/portal/notification-data");
  const { response } = await import("./portal-routes");
  const { host } = await import("../host");
  const { toData } = await import("../compare");

  const mine = eq(offers.id, world.ids.offer);
  const [before] = await db.select().from(offers).where(mine);
  const day = (from: number) => new Date(Math.floor(Date.now() / 86_400_000 + from) * 86_400_000);
  const principal = { workspaceId: world.workspaceId, candidateId: world.ids.candidate };
  const view = () => loadPortalOfferRequests(principal, world.ids.application);
  const ids = { applicationId: world.ids.application, offerId: world.ids.offer };
  const actor = {
    workspaceId: world.workspaceId,
    userId: world.userId,
    permissions: ["offers:manage", "offers:decide"] as const,
    scope: { jobAccess: "all" as const, departments: [], regions: [] },
  };

  await db.update(offers).set({ status: "sent", expiresAt: day(10), decidedAt: null }).where(mine);
  const asked = [
    await createOfferRequestAction({ ...ids, kind: "offer_counter", note: PRIVATE.note }),
    await createOfferRequestAction({ ...ids, kind: "deadline_extension", day: day(20).toISOString().slice(0, 10) }),
    await createOfferRequestAction({ ...ids, kind: "offer_accept_intent", typedName: PRIVATE.typedName }),
  ];
  const waiting = await view();
  const answers = [];
  for (const request of waiting?.requests.filter((entry) => entry.kind !== "offer_accept_intent") ?? []) {
    const result = await answerOfferRequest(actor, {
      id: request.id,
      decision: request.kind === "offer_counter" ? "approve" : "decline",
      message: PRIVATE.answer,
    });
    answers.push(result.ok ? "answered" : result.reason);
  }
  const answered = await view();
  const mail = await Promise.all(
    host.mailbox
      .filter((entry) => entry.workspaceId === world.workspaceId && String(entry.options.subject).includes("your offer"))
      .map(async ({ options }) => ({ subject: options.subject, body: await toData(options.react) })),
  );
  const exported = await response(GET(new Request("http://harly.test/export?format=json")));
  const body = exported.body as { candidateRequests?: unknown };
  const notifications = (await listCandidatePortalNotifications(principal)).filter(
    (row) => row.type === "offer.request_answered",
  );

  await db.update(offers).set({ status: "expired", expiresAt: day(-2) }).where(mine);
  const lapsed = await view();
  const again = await createOfferRequestAction({ ...ids, kind: "deadline_extension", day: day(8).toISOString().slice(0, 10) });
  const afterLapse = await view();

  // Nothing of this is left for the surfaces that follow.
  await db.delete(candidateRequests).where(eq(candidateRequests.workspaceId, world.workspaceId));
  await db.delete(emailOutbox).where(and(eq(emailOutbox.workspaceId, world.workspaceId), eq(emailOutbox.kind, "offer.request.answered")));
  await db.delete(candidatePortalNotifications).where(
    and(eq(candidatePortalNotifications.workspaceId, world.workspaceId), eq(candidatePortalNotifications.type, "offer.request_answered")),
  );
  await db.delete(activityEvents).where(and(eq(activityEvents.workspaceId, world.workspaceId), like(activityEvents.type, "offer.request%")));
  await db.delete(mailThreads).where(and(eq(mailThreads.workspaceId, world.workspaceId), like(mailThreads.subject, "%your offer%")));
  await db
    .update(offers)
    .set({ status: before!.status, expiresAt: before!.expiresAt, decidedAt: before!.decidedAt, updatedAt: before!.updatedAt })
    .where(mine);
  for (let index = host.mailbox.length - 1; index >= 0; index--) {
    const entry = host.mailbox[index]!;
    if (entry.workspaceId === world.workspaceId && String(entry.options.subject).includes("your offer")) host.mailbox.splice(index, 1);
  }

  return { asked, waiting, answers, answered, mail, exported: body.candidateRequests, notifications, lapsed, again, afterLapse };
}

export const offerRequestSurface: Surface = defineSurface({
  name: "offer requests and their answers",
  covers: {
    actions: ["portal/request-actions#createOfferRequestAction"],
    emails: ["offer.request.answered"],
  },
  reveals: "after",
  acts: true,
  observe: roundTrip,
});
