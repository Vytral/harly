import { and, eq, isNull } from "drizzle-orm";
import { createElement } from "react";
import { z } from "zod";

import { candidates, emailOutbox, offers, organization } from "@harly/db";
import { resolveEmailLocale } from "@harly/config/email-locale";
import { OfferExtended, offerExtendedSubject } from "@harly/emails";

import { snapshotOfferTerms } from "@/features/offers/core";
import { isSampleEmailAddress } from "@/features/sample-data/constants";
import { getWorkspaceEmailBranding } from "@/lib/email/branding";
import { outboxMessageId } from "@/lib/email/message-id";
import { findBlockingSuppression } from "@/lib/email/suppression";
import type { sendWorkspaceEmail } from "@/lib/email";

import { byOffer } from "./locale";
import { optional, required } from "./payload";
import { appBaseUrl, log } from "./shared";
import { formatOfferDate, formatOfferSalary } from "./shared-offer";
import { defineOutboxKind } from "./define";

/**
 * "Your offer is still waiting" and "we extended your deadline" emails. They
 * only make sense while the offer is out, so a row whose offer was decided,
 * withdrawn or expired in the meantime is dropped instead of sent.
 */
export default defineOutboxKind({
  kind: "offer.reminder",
  localeRecipient: byOffer,
  payload: z.looseObject({
    offerId: required("Missing offerId in payload."),
    variant: optional<"reminder" | "deadlineExtended">(),
    recipientLocale: optional<string | null>(),
  }),
  async check(
    { row, database, fail, stale, skipSampleRecipient, failSuppressed },
    payload,
  ) {
    const [offer] = await database
      .select()
      .from(offers)
      .where(
        and(
          eq(offers.workspaceId, row.workspaceId),
          eq(offers.id, payload.offerId),
        ),
      )
      .limit(1);
    if (!offer || offer.status !== "sent") {
      return {
        done: await stale("The offer is no longer waiting for an answer."),
      };
    }
    const [recipient] = await database
      .select({
        email: candidates.email,
        firstName: candidates.firstName,
        companyName: organization.name,
      })
      .from(candidates)
      .innerJoin(organization, eq(organization.id, candidates.workspaceId))
      .where(
        and(
          eq(candidates.id, offer.candidateId),
          eq(candidates.workspaceId, row.workspaceId),
          isNull(candidates.deletedAt),
        ),
      )
      .limit(1);
    if (!recipient?.email) {
      return {
        done: await fail("The candidate does not have an email address."),
      };
    }
    if (isSampleEmailAddress(recipient.email))
      return { done: await skipSampleRecipient() };
    // The recipient is the candidate's address at delivery time, so a bounce or
    // complaint recorded since the offer went out must stop the reminders too.
    const blocked = await findBlockingSuppression(
      row.workspaceId,
      [recipient.email],
      "transactional",
    );
    if (blocked) return { done: await failSuppressed(blocked.reason) };

    return {
      data: { offer, recipient: { ...recipient, email: recipient.email } },
    };
  },
  async deliver(
    { row, database, send, fail, options },
    payload,
    { offer, recipient },
  ) {
    const locale = resolveEmailLocale(payload.recipientLocale);
    const branding = await getWorkspaceEmailBranding(row.workspaceId);
    const terms = snapshotOfferTerms(offer);
    const variant = payload.variant ?? "reminder";
    let delivered: Awaited<ReturnType<typeof sendWorkspaceEmail>> = false;
    try {
      delivered = await send(
        {
          to: recipient.email,
          subject: offerExtendedSubject({
            companyName: recipient.companyName,
            jobTitle: terms.title,
            locale,
            variant,
          }),
          react: createElement(OfferExtended, {
            candidateName: recipient.firstName,
            companyName: recipient.companyName,
            companyLogoUrl: branding.logoUrl ?? undefined,
            hideBranding: branding.hideBranding,
            accentColor: branding.primaryColor ?? undefined,
            socialLinks: branding.socialLinks,
            jobTitle: terms.title,
            salary: formatOfferSalary(
              terms.salaryAmount,
              terms.currency,
              terms.salaryPeriod,
              locale,
            ),
            startDate: formatOfferDate(terms.startDate, locale),
            expiresAt: formatOfferDate(terms.expiresAt, locale),
            equity: terms.equity ?? undefined,
            offerUrl: `${appBaseUrl().replace(/\/$/, "")}/portal/applications/${encodeURIComponent(offer.applicationId)}`,
            locale,
            variant,
          }),
          ...options(),
        },
        row.actorId,
      );
    } catch (error) {
      log.error(error, "offer reminder render/send failed");
    }
    if (!delivered) {
      return fail("Email provider did not accept the offer reminder.");
    }
    await database
      .update(emailOutbox)
      .set({
        status: "sent",
        sentAt: new Date(),
        nextRetryAt: null,
        lockedAt: null,
        lockedBy: null,
        providerMessageId: delivered.messageId ?? outboxMessageId(row.id),
      })
      .where(eq(emailOutbox.id, row.id));
    return true;
  },
});
