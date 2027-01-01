import { defineSurface, type Surface } from "../surface";
import type { World } from "../worlds";

/** Runs a portal action and returns what it answered plus what the candidate sees next. */
const action = (
  name: string,
  actions: string[],
  reveals: Surface["reveals"],
  run: (world: World) => Promise<unknown>,
): Surface => defineSurface({ name, covers: { actions }, reveals, acts: true, observe: run });

async function seenInterview(world: World) {
  const { eq } = await import("drizzle-orm");
  const { db, interviews } = await import("@harly/db");
  const [row] = await db.select().from(interviews).where(eq(interviews.id, world.ids.interview));
  return { interviewId: row!.id, scheduledAt: row!.scheduledAt.toISOString() };
}

async function after(world: World, result: unknown) {
  const { listPortalInterviews } = await import("@/server/portal-applications");
  const { listDocumentRequestsForPortal } = await import("@/features/documents/requests-data");
  const scope = { workspaceId: world.workspaceId, candidateId: world.ids.candidate };
  const applicationIds = [world.ids.application];
  return {
    result,
    interviews: await listPortalInterviews({ ...scope, applicationIds, showHiringTeam: true }),
    documents: await listDocumentRequestsForPortal({ ...scope, applicationIds }),
  };
}

const notification = () => import("@/features/portal/notification-actions");

export const portalActionSurfaces: Surface[] = [
  action("confirm interview attendance", ["portal/interview-actions#confirmInterviewAttendanceAction"], "after", async (world) => {
    const { confirmInterviewAttendanceAction } = await import("@/features/portal/interview-actions");
    return after(world, await confirmInterviewAttendanceAction(await seenInterview(world)));
  }),
  action(
    "ask to reschedule an interview",
    ["portal/interview-actions#requestInterviewRescheduleAction", "portal/interview-actions#syncCandidateTimeZoneAction"],
    "after",
    async (world) => {
      const actions = await import("@/features/portal/interview-actions");
      await actions.syncCandidateTimeZoneAction({ timeZone: "Europe/Madrid" });
      return after(world, await actions.requestInterviewRescheduleAction({ ...(await seenInterview(world)), note: "Later, please" }));
    },
  ),
  action(
    "offer actions",
    [
      "portal/offer-actions#declineOfferFromPortal",
      "portal/actions#createOfferSigningViewAction",
      "portal/actions#checkOfferSignatureAction",
      "portal/native-sign-actions#signOfferNatively",
    ],
    "never",
    async (world) => {
      const { declineOfferFromPortal } = await import("@/features/portal/offer-actions");
      const actions = await import("@/features/portal/actions");
      const { signOfferNatively } = await import("@/features/portal/native-sign-actions");
      const applicationId = world.ids.application;
      return [
        await declineOfferFromPortal({ offerId: world.ids.offer, reasonCode: "other" }),
        await actions.createOfferSigningViewAction({ applicationId }),
        await actions.checkOfferSignatureAction({ applicationId }),
        await signOfferNatively({ offerId: world.ids.offer, signatureVectorBase64: "x", consent: true }),
      ];
    },
  ),
  action(
    "document actions",
    ["portal/document-actions#createDocumentSigningViewAction", "portal/document-actions#submitDocumentRequestAction"],
    // The answer carries the interviews.
    "after",
    async (world) => {
      const documents = await import("@/features/portal/document-actions");
      const signing = await documents.createDocumentSigningViewAction({ requestId: world.ids.signatureRequest });
      // A signing link is a new secret every time: only whether one was given is compared.
      const view = signing.ok ? { ok: true, hasUrl: Boolean(signing.signingUrl) } : signing;
      const upload = await documents.submitDocumentRequestAction({
        requestId: world.ids.uploadRequest,
        originalName: "proof.pdf",
        mimeType: "application/pdf",
        sizeBytes: 10,
        checksum: "0".repeat(64),
        storageKey: `tests/secrecy/proof.pdf`,
      });
      return after(world, { view, upload });
    },
  ),
  action(
    "notification actions",
    [
      "portal/notification-actions#markCandidatePortalNotificationRead",
      "portal/notification-actions#markCandidatePortalNotificationUnread",
      "portal/notification-actions#markAllCandidatePortalNotificationsRead",
      "portal/notification-actions#deleteCandidatePortalNotification",
      "portal/notification-actions#deleteAllCandidatePortalNotifications",
    ],
    "after",
    async (world) => {
      const actions = await notification();
      const notificationId = world.ids.notification;
      const steps = [
        () => actions.markCandidatePortalNotificationRead({ notificationId }),
        () => actions.markCandidatePortalNotificationUnread({ notificationId }),
        () => actions.markAllCandidatePortalNotificationsRead(),
        () => actions.deleteCandidatePortalNotification({ notificationId }),
        () => actions.deleteAllCandidatePortalNotifications(),
      ];
      const { listCandidatePortalNotifications } = await import("@/features/portal/notification-data");
      const scope = { workspaceId: world.workspaceId, candidateId: world.ids.candidate };
      const seen = [];
      for (const step of steps) {
        seen.push({ result: await step(), notifications: await listCandidatePortalNotifications(scope) });
      }
      return seen;
    },
  ),
];

async function applyFromPortal(world: Parameters<Surface["observe"]>[0], jobId: string) {
  const { submitPortalApplicationAction } = await import("@/features/portal/apply-actions");
  const form = new FormData();
  form.set("portalPerson", world.ids.candidate);
  form.set("firstName", "Casey");
  form.set("lastName", "Doe");
  form.set("consentGiven", "true");
  const result = await submitPortalApplicationAction({ jobId }, { status: "idle" }, form);
  // The new id differs between the twins by construction.
  return { ok: result.status === "success", error: result.message ?? result.fieldErrors };
}

/** Applying again changes the most, so it runs last (see `index.ts`). */
export const applyAgainSurfaces: Surface[] = [
  action("apply to another job from the portal", ["portal/apply-actions#submitPortalApplicationAction"], "never", (world) =>
    applyFromPortal(world, world.ids.otherJob),
  ),
  action("apply again from the portal", ["portal/apply-actions#submitPortalApplicationAction"], "after", (world) =>
    applyFromPortal(world, world.ids.job),
  ),
  defineSurface({
    name: "apply again from the public API",
    covers: { routes: ["api/public/v1/jobs/[slug]/applications/route.ts"] },
    // The answer never changes; the confirmation email it may send does.
    reveals: "after",
    acts: true,
    observe: async (world) => {
      const { NextRequest } = await import("next/server");
      const { POST } = await import("@/app/api/public/v1/jobs/[slug]/applications/route");
      const { response } = await import("./portal-routes");
      const request = new NextRequest(`http://harly.test/apply?workspace=${world.slug}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": world.ip },
        body: JSON.stringify({ firstName: "Casey", lastName: "Doe", email: world.email, consentGiven: true }),
      });
      const answer = await response(POST(request as never, { params: Promise.resolve({ slug: world.jobSlug }) } as never));
      return { answer, mail: await world.deliver() };
    },
  }),
];
