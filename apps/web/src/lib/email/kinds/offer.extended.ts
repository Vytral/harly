import { and, eq, exists, isNull } from "drizzle-orm";
import { createElement } from "react";
import { z } from "zod";

import {
  activityEvents,
  applications,
  candidates,
  db,
  documentAssociations,
  documents,
  emailOutbox,
  offers,
  organization,
} from "@harly/db";
import { resolveEmailLocale } from "@harly/config/email-locale";
import {
  CustomTemplateEmail,
  OfferExtended,
  offerExtendedSubject,
} from "@harly/emails";

import { renderActiveEmailTemplate } from "@/features/email-templates/data";
import {
  offerMatchesTerms,
  parseOfferTermsSnapshot,
  snapshotOfferTerms,
} from "@/features/offers/core";
import {
  persistOfferEvent,
  publishOfferEvents,
} from "@/features/offers/events";
import { isSampleEmailAddress } from "@/features/sample-data/constants";
import { getWorkspaceEmailBranding } from "@/lib/email/branding";
import { outboxMessageId } from "@/lib/email/message-id";
import { findBlockingSuppression } from "@/lib/email/suppression";
import { storage } from "@/lib/storage";
import type { sendWorkspaceEmail } from "@/lib/email";
import type { OfferTermsSnapshot } from "@/features/offers/core";
import type { PersistedOfferEvent } from "@/features/offers/events";

import { byOffer } from "./locale";
import { optional, required } from "./payload";
import { appBaseUrl, log, recordOutboundConversation } from "./shared";
import { formatOfferDate, formatOfferSalary } from "./shared-offer";
import { defineOutboxKind } from "./define";

export default defineOutboxKind({
  kind: "offer.extended",
  localeRecipient: byOffer,
  payload: z.looseObject({
    offerId: required("Missing offerId in payload."),
    terms: optional<unknown>(),
    recipientLocale: optional<string | null>(),
  }),
  async check(
    { row, fail, stale, skipSampleRecipient, failSuppressed },
    payload,
  ) {
    const [offer] = await db
      .select()
      .from(offers)
      .where(
        and(
          eq(offers.workspaceId, row.workspaceId),
          eq(offers.id, payload.offerId),
        ),
      )
      .limit(1);

    // Idempotency: if the offer was already extended, just acknowledge the row.
    if (offer?.status === "sent") {
      await db
        .update(emailOutbox)
        .set({
          status: "sent",
          sentAt: new Date(),
          nextRetryAt: null,
          lockedAt: null,
          lockedBy: null,
        })
        .where(eq(emailOutbox.id, row.id));
      return { done: true };
    }

    if (!offer || offer.status !== "draft") {
      return {
        done: await fail(
          `Offer is not deliverable (status: ${offer?.status ?? "missing"}).`,
        ),
      };
    }

    const frozenTerms: OfferTermsSnapshot | null = payload.terms
      ? parseOfferTermsSnapshot(payload.terms)
      : snapshotOfferTerms(offer);
    if (!frozenTerms || !offerMatchesTerms(offer, frozenTerms)) {
      return {
        done: await stale(
          "Offer terms changed after the send request; no email was delivered.",
        ),
      };
    }

    const [application] = await db
      .select({
        status: applications.status,
        candidateId: applications.candidateId,
        jobId: applications.jobId,
      })
      .from(applications)
      .where(
        and(
          eq(applications.workspaceId, row.workspaceId),
          eq(applications.id, offer.applicationId),
        ),
      )
      .limit(1);
    if (
      !application ||
      application.status !== "active" ||
      application.candidateId !== offer.candidateId ||
      application.jobId !== offer.jobId
    ) {
      return { done: await fail("The application is no longer active.") };
    }

    const [recipient] = await db
      .select({
        email: candidates.email,
        firstName: candidates.firstName,
        lastName: candidates.lastName,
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
    if (isSampleEmailAddress(recipient.email)) {
      return { done: await skipSampleRecipient() };
    }
    const blocked = await findBlockingSuppression(
      row.workspaceId,
      [recipient.email],
      "transactional",
    );
    if (blocked) return { done: await failSuppressed(blocked.reason) };
    return {
      data: {
        offer,
        frozenTerms,
        recipient: { ...recipient, email: recipient.email },
      },
    };
  },
  async deliver(
    { row, send, fail, candidateOptions },
    payload,
    { offer, frozenTerms, recipient },
  ) {
    const replyDelivery = await candidateOptions({
      email: recipient.email,
      applicationId: offer.applicationId,
      candidateId: offer.candidateId,
    });

    let delivered: Awaited<ReturnType<typeof sendWorkspaceEmail>> = false;
    const recipientLocale = resolveEmailLocale(payload.recipientLocale);
    let offerSubject = "";
    const startDate = formatOfferDate(frozenTerms.startDate, recipientLocale);
    const expiresAt = formatOfferDate(frozenTerms.expiresAt, recipientLocale);
    const salary = formatOfferSalary(
      frozenTerms.salaryAmount,
      frozenTerms.currency,
      frozenTerms.salaryPeriod,
      recipientLocale,
    );
    const offerUrl = `${appBaseUrl().replace(/\/$/, "")}/portal/applications/${encodeURIComponent(offer.applicationId)}`;
    try {
      const branding = await getWorkspaceEmailBranding(row.workspaceId);
      // DocuSeal submissions already contain the selected ATS documents. Do not
      // leak a second copy through the notification email or exceed Resend's
      // attachment limits.
      const offerDocuments = offer.esignSubmissionId
        ? []
        : await db
            .select({
              name: documents.name,
              mimeType: documents.mimeType,
              storageKey: documents.storageKey,
            })
            .from(documentAssociations)
            .innerJoin(
              documents,
              eq(documents.id, documentAssociations.documentId),
            )
            .where(
              and(
                eq(documentAssociations.workspaceId, row.workspaceId),
                eq(documentAssociations.targetType, "offer"),
                eq(documentAssociations.targetId, offer.id),
                eq(documents.status, "active"),
              ),
            )
            .limit(40);
      const attachments = [] as Array<{
        filename: string;
        content: Buffer;
        contentType: string;
      }>;
      let attachmentBytes = 0;
      for (const document of offerDocuments) {
        const content = await storage.read(document.storageKey);
        attachmentBytes += content.byteLength;
        if (attachmentBytes > 35 * 1024 * 1024) {
          throw new Error(
            "Offer attachments exceed the email provider's 35 MB limit.",
          );
        }
        attachments.push({
          filename: document.name,
          content,
          contentType: document.mimeType,
        });
      }

      const custom = await renderActiveEmailTemplate(
        row.workspaceId,
        "offer",
        {
          candidate_first_name: recipient.firstName,
          candidate_last_name: recipient.lastName,
          candidate_full_name: `${recipient.firstName} ${recipient.lastName}`,
          job_title: frozenTerms.title,
          company_name: recipient.companyName,
          offer_salary: salary ?? undefined,
          offer_expiry: expiresAt ?? undefined,
          offer_start_date: startDate ?? undefined,
          offer_url: offerUrl,
        },
        recipientLocale,
      );

      const offerSubjectValue = custom
        ? custom.subject
        : offerExtendedSubject({
            companyName: recipient.companyName,
            jobTitle: frozenTerms.title,
            locale: recipientLocale,
          });
      offerSubject = offerSubjectValue;

      delivered = await send(
        custom
          ? {
              to: recipient.email,
              subject: offerSubject,
              react: createElement(CustomTemplateEmail, {
                bodyHtml: custom.bodyHtml,
                locale: recipientLocale,
                companyName: recipient.companyName,
                companyLogoUrl: branding.logoUrl ?? undefined,
                hideBranding: branding.hideBranding,
                accentColor: branding.primaryColor ?? undefined,
                socialLinks: branding.socialLinks,
              }),
              ...replyDelivery,
              attachments,
            }
          : {
              to: recipient.email,
              subject: offerSubject,
              react: createElement(OfferExtended, {
                candidateName: recipient.firstName,
                companyName: recipient.companyName,
                companyLogoUrl: branding.logoUrl ?? undefined,
                hideBranding: branding.hideBranding,
                accentColor: branding.primaryColor ?? undefined,
                socialLinks: branding.socialLinks,
                jobTitle: frozenTerms.title,
                salary,
                startDate,
                expiresAt,
                equity: frozenTerms.equity ?? undefined,
                offerUrl,
                locale: recipientLocale,
              }),
              ...replyDelivery,
              attachments,
            },
        row.actorId,
      );
    } catch (error) {
      log.error(error, "offer email render/send failed");
    }

    if (!delivered) {
      return fail("Email provider did not accept the offer.");
    }

    let offerTransitioned = false;
    let sentEvent: PersistedOfferEvent | null = null;
    await db.transaction(async (tx) => {
      const [transitioned] = await tx
        .update(offers)
        .set({ status: "sent", sentAt: new Date(), updatedAt: new Date() })
        .where(
          and(
            eq(offers.workspaceId, row.workspaceId),
            eq(offers.id, offer.id),
            eq(offers.status, "draft"),
            eq(offers.title, frozenTerms.title),
            frozenTerms.salaryAmount === null
              ? isNull(offers.salaryAmount)
              : eq(offers.salaryAmount, frozenTerms.salaryAmount),
            frozenTerms.currency === null
              ? isNull(offers.currency)
              : eq(offers.currency, frozenTerms.currency),
            frozenTerms.salaryPeriod === null
              ? isNull(offers.salaryPeriod)
              : eq(offers.salaryPeriod, frozenTerms.salaryPeriod),
            frozenTerms.equity === null
              ? isNull(offers.equity)
              : eq(offers.equity, frozenTerms.equity),
            frozenTerms.startDate === null
              ? isNull(offers.startDate)
              : eq(offers.startDate, frozenTerms.startDate),
            frozenTerms.expiresAt === null
              ? isNull(offers.expiresAt)
              : eq(offers.expiresAt, frozenTerms.expiresAt),
            frozenTerms.notes === null
              ? isNull(offers.notes)
              : eq(offers.notes, frozenTerms.notes),
            // Revalidate after the provider accepted the email. A withdrawal or
            // terminal application decision must never be overwritten by this
            // worker's late success callback.
            exists(
              db
                .select({ id: applications.id })
                .from(applications)
                .where(
                  and(
                    eq(applications.workspaceId, row.workspaceId),
                    eq(applications.id, offer.applicationId),
                    eq(applications.status, "active"),
                  ),
                ),
            ),
          ),
        )
        .returning();
      offerTransitioned = Boolean(transitioned);
      if (transitioned) {
        sentEvent = await persistOfferEvent(tx, "offer.sent", transitioned, {
          actorUserId: row.actorId,
        });
      }
      await tx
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
    });

    if (!offerTransitioned) {
      log.warn(
        { offerId: offer.id, applicationId: offer.applicationId },
        "offer email delivered after offer/application became non-actionable",
      );
      return true;
    }

    if (sentEvent) {
      await publishOfferEvents([sentEvent]).catch((error) =>
        log.error(error, "offer.sent follow-up failed after commit"),
      );
    }

    if (row.actorId) {
      await db.insert(activityEvents).values({
        workspaceId: row.workspaceId,
        actorId: row.actorId,
        entityType: "application",
        entityId: offer.applicationId,
        type: "offer.sent",
        metadata: { title: offer.title, outboxId: row.id },
      });
    }

    await recordOutboundConversation({
      workspaceId: row.workspaceId,
      toEmail: recipient.email,
      subject: offerSubject,
      outboxRowId: row.id,
      candidateId: offer.candidateId,
      applicationId: offer.applicationId,
      delivered,
    });

    return true;
  },
});
