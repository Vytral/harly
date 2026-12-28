"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { OFFER_REQUEST_NAME_MAX_LENGTH, OFFER_REQUEST_NOTE_MAX_LENGTH } from "@/features/candidate-requests/shared";
import { getTranslations } from "@/i18n/server";
import { createLogger } from "@/lib/logger";
import { PORTAL_SESSION_COOKIE, resolvePortalSession } from "@/lib/portal-auth";

import { createOfferRequest } from "./requests";

const log = createLogger("portal-offer-request-actions");

const ids = { applicationId: z.uuid(), offerId: z.uuid() };
const note = z.string().max(OFFER_REQUEST_NOTE_MAX_LENGTH);
const requestSchema = z.discriminatedUnion("kind", [
  z.object({ ...ids, kind: z.literal("deadline_extension"), day: z.iso.date(), note: note.optional() }),
  z.object({ ...ids, kind: z.literal("offer_counter"), note }),
  z.object({ ...ids, kind: z.literal("offer_accept_intent"), typedName: z.string().max(OFFER_REQUEST_NAME_MAX_LENGTH) }),
]);

/** The candidate asks something about their offer. */
export async function createOfferRequestAction(
  input: z.input<typeof requestSchema>,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const t = await getTranslations("server.portal.offerRequests");
  try {
    const token = (await cookies()).get(PORTAL_SESSION_COOKIE)?.value;
    const session = token ? await resolvePortalSession(token) : null;
    if (!session) return { ok: false, error: t("sessionExpired") };
    const parsed = requestSchema.safeParse(input);
    if (!parsed.success) return { ok: false, error: t("invalid") };
    const result = await createOfferRequest(session, parsed.data);
    if (!result.ok) return { ok: false, error: t(result.reason) };
    revalidatePath(`/portal/applications/${parsed.data.applicationId}`);
    revalidatePath(`/dashboard/candidates/${session.candidateId}`);
    return { ok: true };
  } catch (error) {
    log.error({ error }, "portal offer request failed");
    return { ok: false, error: t("failed") };
  }
}
