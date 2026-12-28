import { eq } from "drizzle-orm";

import { db, organization, type CandidateLink } from "@harly/db";

import { getTranslations } from "@/i18n/server";
import { OfferSigningRevocationError } from "@/features/offers/close-for-application";
import { isPortalEnabled } from "@/lib/portal-auth";
import { asCandidateSees } from "@/features/portal/rejection-visibility";
import {
  applyWithdrawal,
  candidateWithdrawalEnabled,
  hasAcceptedOffer,
  ownApplication,
  prepareWithdrawal,
} from "@/features/portal/withdraw";

import { candidateAt } from "../first-entry";
import { CandidateLinkBusy, defineLinkPurpose } from "./define";

/** The link's candidate and application, only while both are as they were. */
async function subject(link: CandidateLink) {
  const { workspaceId, candidateId, applicationId } = link;
  if (!candidateId || !applicationId || !(await candidateWithdrawalEnabled(workspaceId))) return null;
  if (!(await candidateAt(workspaceId, candidateId, { emailHash: link.data.emailHash }))) return null;
  const application = await ownApplication({ workspaceId, candidateId }, applicationId);
  return application ? { application, principal: { workspaceId, candidateId } } : null;
}

export default defineLinkPurpose({
  purpose: "withdraw",
  /** Each application has its own link. */
  keepSiblings: true,
  async describe(link, state) {
    const found = await subject(link);
    if (!found) return null;
    const { workspaceId } = link;
    // What they would see in the portal: a held rejection reads as in progress.
    const [seen] = await asCandidateSees(workspaceId, [found.application]);
    const t = await getTranslations("pages.candidateLinks.withdraw");
    const [workspace] = await db
      .select({ name: organization.name })
      .from(organization)
      .where(eq(organization.id, workspaceId))
      .limit(1);
    const values = { job: found.application.jobTitle, company: workspace?.name ?? "" };
    const action = (await isPortalEnabled(workspaceId))
      ? { action: { href: `/portal/applications/${found.application.id}`, label: t("openPortal") } }
      : {};
    const page = (key: "done" | "closed" | "used" | "expired" | "accepted") => ({
      title: t(`${key}Title`),
      body: t(`${key}Body`, values),
      ...action,
    });
    if (seen?.status === "withdrawn") return page("done");
    if (state !== "valid") return page(state);
    if (seen?.status !== "active") return page("closed");
    if (await hasAcceptedOffer(workspaceId, found.application.id)) return page("accepted");
    return {
      title: t("validTitle"),
      body: t("validBody", values),
      note: t("validNote"),
      submit: t("submit"),
    };
  },
  async prepare(link) {
    const found = await subject(link);
    if (!found) return null;
    const prepared = await prepareWithdrawal(found.principal, {
      applicationId: found.application.id,
      reasonCode: null,
      note: "",
    });
    // Already withdrawn spends the link; any other answer keeps it.
    if ("ok" in prepared && !prepared.ok && prepared.reason === "try_again") throw new CandidateLinkBusy();
    if ("ok" in prepared) return prepared.ok ? { done: true as const } : null;
    return { done: false as const, prepared };
  },
  async redeem(tx, _link, request) {
    if (request.done) return {};
    const { result, followUp } = await applyWithdrawal(tx, request.prepared).catch((error) => {
      // The signature request could not be revoked: nothing was changed.
      if (error instanceof OfferSigningRevocationError) throw new CandidateLinkBusy();
      throw error;
    });
    return result.ok ? { after: followUp } : null;
  },
});
