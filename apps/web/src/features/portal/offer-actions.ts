"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getTranslations } from "@/i18n/server";

import { OfferDecisionError } from "@/features/offers/decision";
import { decideOfferNow, OfferLifecycleError } from "@/features/offers/lifecycle";
import { OFFER_DECLINE_REASON_CODES } from "@/features/offers/shared";
import { db, offers } from "@harly/db";
import { and, eq } from "drizzle-orm";
import { createLogger } from "@/lib/logger";
import { PORTAL_SESSION_COOKIE, resolvePortalSession } from "@/lib/portal-auth";

const log = createLogger("portal-offer-actions");

const declineSchema = z.object({
  offerId: z.uuid(),
  reasonCode: z.enum(OFFER_DECLINE_REASON_CODES),
  reason: z.string().trim().max(2000).nullable().optional(),
});

export type PortalOfferResult = { ok: true } | { ok: false; error: string };

/**
 * The candidate declines their own offer from the portal, with a reason
 * category and optional words. It goes through the same decision as every
 * other path (activity, hiring-team notification, closing the signing
 * request), with the candidate as the source and no staff user as actor.
 */
export async function declineOfferFromPortal(input: unknown): Promise<PortalOfferResult> {
  const t = await getTranslations("server.portal.offerActions");
  const token = (await cookies()).get(PORTAL_SESSION_COOKIE)?.value;
  const session = token ? await resolvePortalSession(token) : null;
  if (!session) return { ok: false, error: t("sessionExpired") };
  const parsed = declineSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: t("invalidDecline") };

  // The offer must belong to this candidate in this workspace.
  const [offer] = await db
    .select({ id: offers.id, applicationId: offers.applicationId })
    .from(offers)
    .where(
      and(
        eq(offers.id, parsed.data.offerId),
        eq(offers.workspaceId, session.workspaceId),
        eq(offers.candidateId, session.candidateId),
      ),
    )
    .limit(1);
  if (!offer) return { ok: false, error: t("offerNotFound") };

  try {
    await decideOfferNow({
      workspaceId: session.workspaceId,
      actorUserId: null,
      offerId: offer.id,
      decision: "declined",
      source: "portal",
      declineReasonCode: parsed.data.reasonCode,
      declineReason: parsed.data.reason ?? null,
    });
  } catch (error) {
    if (error instanceof OfferDecisionError && error.code === "offerExpired") {
      return { ok: false, error: t("offerExpired") };
    }
    if (error instanceof OfferLifecycleError || error instanceof OfferDecisionError) {
      return { ok: false, error: t("offerNotWaiting") };
    }
    log.error({ error, offerId: offer.id }, "portal decline failed");
    return { ok: false, error: t("declineFailed") };
  }

  revalidatePath(`/portal/applications/${offer.applicationId}`);
  return { ok: true };
}
