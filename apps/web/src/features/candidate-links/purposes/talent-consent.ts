import { eq } from "drizzle-orm";
import { getLocale } from "next-intl/server";

import { db, organization } from "@harly/db";

import { getTranslations } from "@/i18n/server";

import { CONSENT_LINK_PURPOSE, consentPerson } from "../../talent-consent/links";
import {
  announceConsent,
  consentOffer,
  grantConsent,
  liveConsent,
  withdrawConsent,
  type ConsentOffer,
} from "../../talent-consent/service";

import { defineLinkPurpose } from "./define";

type Prepared = { offer: ConsentOffer | null; locale: string };

/** Renew or withdraw from an email, without signing in. One press either way. */
export default defineLinkPurpose<Prepared>({
  purpose: CONSENT_LINK_PURPOSE,
  async describe(link, state) {
    if (!(await consentPerson(link.workspaceId, link.candidateId, link.data.emailHash))) return null;
    const t = await getTranslations("pages.candidateLinks.talentConsent");
    const [workspace] = await db
      .select({ name: organization.name })
      .from(organization)
      .where(eq(organization.id, link.workspaceId))
      .limit(1);
    const values = { company: workspace?.name ?? "" };
    if (state !== "valid") {
      return {
        title: t(state === "used" ? "usedTitle" : "expiredTitle"),
        body: t(state === "used" ? "usedBody" : "expiredBody", values),
      };
    }
    if (link.data.action === "withdraw") {
      const current = await liveConsent(link.workspaceId, link.candidateId!);
      if (!current) return { title: t("nothingTitle"), body: t("nothingBody", values) };
      return { title: t("withdrawTitle"), body: t("withdrawBody", values), submit: t("withdraw") };
    }
    const offer = await consentOffer(link.workspaceId);
    if (!offer) return null;
    return {
      title: t("renewTitle"),
      body: offer.text,
      note: t("renewNote"),
      submit: t("renew", { months: offer.months }),
      hidden: { textHash: offer.textHash },
    };
  },
  async prepare(link, form) {
    const locale = await getLocale();
    if (link.data.action === "withdraw") return { offer: null, locale };
    const offer = await consentOffer(link.workspaceId);
    return offer && offer.textHash === form.get("textHash") ? { offer, locale } : null;
  },
  async redeem(tx, link, { offer, locale }) {
    const { workspaceId, candidateId } = link;
    if (!(await consentPerson(workspaceId, candidateId, link.data.emailHash, tx))) return null;
    if (!offer) {
      await withdrawConsent(tx, workspaceId, candidateId!);
      return {
        redirectTo: "/c/done?thanks=withdrawn",
        after: () => announceConsent(workspaceId, candidateId!, null),
      };
    }
    const granted = await grantConsent(tx, {
      workspaceId,
      candidateId: candidateId!,
      offer,
      locale,
      source: "email_link",
    });
    if (!granted) return null;
    return {
      redirectTo: "/c/done?thanks=renewed",
      after: () => announceConsent(workspaceId, candidateId!, granted.expiresAt),
    };
  },
});
