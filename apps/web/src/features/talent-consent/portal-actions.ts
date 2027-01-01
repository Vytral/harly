"use server";

import { cookies, headers } from "next/headers";
import { after } from "next/server";
import { revalidatePath } from "next/cache";
import { getLocale } from "next-intl/server";

import { db } from "@harly/db";

import { getTranslations } from "@/i18n/server";
import { withDeliveryBudget } from "@/lib/email/delivery-budget";
import { processEmailOutbox } from "@/lib/email/outbox-processor";
import { createLogger } from "@/lib/logger";
import { PORTAL_SESSION_COOKIE, resolvePortalSession } from "@/lib/portal-auth";
import { enforcePersistentRateLimit } from "@/server/api/ratelimit";

import { announceConsent, consentOffer, grantConsent, withdrawConsent } from "./service";

const log = createLogger("talent-consent");

export type ConsentActionResult = { ok: true } | { ok: false; error: string };

async function portalSession() {
  const token = (await cookies()).get(PORTAL_SESSION_COOKIE)?.value;
  return token ? await resolvePortalSession(token) : null;
}

/** `textHash` names the words the candidate was shown: no other words are recorded as agreed to. */
export async function giveTalentConsentAction(textHash: string): Promise<ConsentActionResult> {
  const t = await getTranslations("server.talentConsent");
  try {
    const session = await portalSession();
    if (!session) return { ok: false, error: t("sessionExpired") };
    const { workspaceId, candidateId } = session;
    await enforcePersistentRateLimit(`talent-consent:${candidateId}`, { limit: 10, windowMs: 60 * 60_000 });
    const offer = await consentOffer(workspaceId);
    if (!offer || offer.textHash !== textHash) return { ok: false, error: t("changed") };
    const locale = await getLocale();
    const incoming = await headers();
    const granted = await db.transaction((tx) =>
      grantConsent(tx, {
        workspaceId,
        candidateId,
        offer,
        locale,
        source: "portal",
        userAgent: incoming.get("user-agent")?.slice(0, 300),
      }),
    );
    if (!granted) return { ok: false, error: t("failed") };
    await announceConsent(workspaceId, candidateId, granted.expiresAt);
    after(() =>
      withDeliveryBudget(processEmailOutbox({ ids: granted.mailIds, workspaceId })).catch((error) =>
        log.error({ error }, "consent confirmation will be retried by the worker"),
      ),
    );
    revalidatePath("/portal", "layout");
    return { ok: true };
  } catch (error) {
    log.error({ error }, "talent consent could not be given");
    return { ok: false, error: t("failed") };
  }
}

export async function withdrawTalentConsentAction(): Promise<ConsentActionResult> {
  const t = await getTranslations("server.talentConsent");
  try {
    const session = await portalSession();
    if (!session) return { ok: false, error: t("sessionExpired") };
    const { workspaceId, candidateId } = session;
    const ended = await db.transaction((tx) => withdrawConsent(tx, workspaceId, candidateId));
    if (ended) await announceConsent(workspaceId, candidateId, null);
    revalidatePath("/portal", "layout");
    return { ok: true };
  } catch (error) {
    log.error({ error }, "talent consent could not be withdrawn");
    return { ok: false, error: t("failed") };
  }
}
