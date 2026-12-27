import { eq } from "drizzle-orm";

import { db, organization, type CandidateLink } from "@harly/db";

import { getTranslations } from "@/i18n/server";
import { isPortalEnabled } from "@/lib/portal-auth";
import { withPortalDestination } from "@/lib/portal-destination";
import { getPortalAuthMethods } from "@/lib/portal-auth-methods";

import { candidateAt, emailEntryAllowed, isCredentialless } from "../first-entry";
import { renewFirstEntry } from "../notices";
import { defineLinkPurpose } from "./define";

const destination = (link: CandidateLink) =>
  link.applicationId ? `/portal/applications/${link.applicationId}` : "/portal/dashboard";

/** Enough to recognize one's own address, not enough to read someone else's. */
export function maskEmail(email: string): string {
  const [name = "", domain = ""] = email.split("@");
  return `${name.slice(0, 1)}•••@${domain}`;
}

export default defineLinkPurpose({
  purpose: "first_entry",
  async describe(link, state) {
    if (!link.candidateId || !(await isPortalEnabled(link.workspaceId))) return null;
    const candidate = await candidateAt(link.workspaceId, link.candidateId, {
      emailHash: link.data.emailHash,
    });
    if (!candidate) return null;
    const t = await getTranslations("pages.candidateLinks.firstEntry");
    const signIn = {
      href: withPortalDestination("/portal/login", destination(link)),
      label: t("signInInstead"),
    };
    const renewable =
      (await emailEntryAllowed(link.workspaceId)) && (await isCredentialless(link.candidateId));
    const email = maskEmail(candidate.email);
    if (state === "valid") {
      if (!renewable) return null;
      const [workspace] = await db
        .select({ name: organization.name })
        .from(organization)
        .where(eq(organization.id, link.workspaceId))
        .limit(1);
      return {
        title: t("validTitle"),
        body: t("validBody", { company: workspace?.name ?? "", email }),
        note: t("validNote"),
        submit: t("submit"),
        signsIn: { candidateId: link.candidateId },
      };
    }
    return {
      title: t(state === "used" ? "usedTitle" : "expiredTitle"),
      body: t(state === "used" ? "usedBody" : "expiredBody"),
      ...(renewable ? { submit: t("renew") } : {}),
      action: signIn,
    };
  },
  async prepare(link) {
    if (!(await emailEntryAllowed(link.workspaceId))) return null;
    const methods = await getPortalAuthMethods(link.workspaceId);
    return { offerPassword: methods.password };
  },
  async redeem(tx, link, { offerPassword }) {
    const { workspaceId, candidateId } = link;
    if (!candidateId) return null;
    if (!(await candidateAt(workspaceId, candidateId, { emailHash: link.data.emailHash }, tx))) return null;
    if (!(await isCredentialless(candidateId, tx))) return null;
    return {
      signIn: { candidateId, workspaceId },
      redirectTo: offerPassword
        ? withPortalDestination("/portal/profile?setup=password", destination(link))
        : destination(link),
    };
  },
  renew: renewFirstEntry,
});
