"use server";

import { cookies, headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { and, eq, isNull } from "drizzle-orm";
import { getTranslations } from "@/i18n/server";
import { z } from "zod";

import {
  candidates,
  applications,
  db,
  documentAssociations,
  documents,
  offers,
} from "@harly/db";
import { OFFER_LETTER_TARGET_TYPE } from "@harly/db/document-targets";

import { PORTAL_SESSION_COOKIE, resolvePortalSession } from "@/lib/portal-auth";
import { hashOfferTerms } from "@/features/offers/core";
import { OfferDecisionError } from "@/features/offers/decision";
import { ESIGN_CONSENT_VERSION } from "@/lib/esign/native/consent";
import { finalizeNativeSignature } from "@/lib/esign/native/finalize";
import { resolveClientIp } from "@/server/security/client-ip";
import {
  ensureNativeOfferEnvelope,
  isNativeOfferSubmission,
} from "@/lib/esign/native/offer-signing";
import {
  isNativeOfferAcceptanceAvailable,
  isSignableNativeFieldsSnapshot,
} from "@/lib/esign/native/fields";
import { createLogger } from "@/lib/logger";
import {
  MAX_VECTOR_COMPRESSED_CHARS,
  validateVectorSaveInput,
} from "@/features/documents/signature-vector";

const log = createLogger("portal-native-sign");

const inputSchema = z.object({
  offerId: z.uuid(),
  signatureVectorBase64: z.string().min(1).max(MAX_VECTOR_COMPRESSED_CHARS),
  textValues: z.record(z.string(), z.string().max(200)).optional(),
  /** The candidate ticked the e-sign disclosure. The timestamp is stamped by the server. */
  consent: z.literal(true),
});

export type PortalNativeSignResult = { ok: true } | { ok: false; error: string };

async function getCandidatePortalSession() {
  const token = (await cookies()).get(PORTAL_SESSION_COOKIE)?.value;
  return token ? resolvePortalSession(token) : null;
}

/** Candidate self-signs their offer letter in-portal — the native counterpart
 *  to the DocuSeal hosted-signing-page redirect. */
export async function signOfferNatively(input: unknown): Promise<PortalNativeSignResult> {
  const t = await getTranslations("server.portal.nativeSign");
  const session = await getCandidatePortalSession();
  if (!session) return { ok: false, error: t("sessionExpired") };
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) {
    // The disclosure is part of the signature: refuse to sign without it.
    const missingConsent = parsed.error.issues.some((issue) => issue.path[0] === "consent");
    return { ok: false, error: missingConsent ? t("consentRequired") : t("invalidSignature") };
  }

  const [offer] = await db
    .select({
      id: offers.id,
      status: offers.status,
      candidateId: offers.candidateId,
      applicationId: offers.applicationId,
      createdById: offers.createdById,
      esignSubmissionId: offers.esignSubmissionId,
      signatureEnvelopeRefId: offers.signatureEnvelopeRefId,
      jobId: offers.jobId,
      title: offers.title,
      expiresAt: offers.expiresAt,
      applicationStatus: applications.status,
      terms: offers,
    })
    .from(offers)
    .innerJoin(
      candidates,
      and(
        eq(candidates.id, offers.candidateId),
        eq(candidates.workspaceId, offers.workspaceId),
        isNull(candidates.deletedAt),
      ),
    )
    .innerJoin(
      applications,
      and(
        eq(applications.id, offers.applicationId),
        eq(applications.workspaceId, offers.workspaceId),
      ),
    )
    .where(
      and(
        eq(offers.id, parsed.data.offerId),
        eq(offers.workspaceId, session.workspaceId),
        eq(offers.candidateId, session.candidateId),
      ),
    )
    .limit(1);
  if (!offer) return { ok: false, error: t("offerNotFound") };
  if (offer.status !== "sent") return { ok: false, error: t("offerNotAwaiting") };
  if (!isNativeOfferSubmission(offer.esignSubmissionId)) {
    return { ok: false, error: t("notNative") };
  }
  if (
    !isNativeOfferAcceptanceAvailable({
      offerStatus: offer.status,
      applicationStatus: offer.applicationStatus,
      expiresAt: offer.expiresAt,
    })
  ) {
    return { ok: false, error: t("offerUnavailable") };
  }

  // The letter on screen must be the one the offer's current terms produce.
  if (offer.terms.letterTermsHash !== hashOfferTerms(offer.terms)) {
    return { ok: false, error: t("offerUnavailable") };
  }

  const [association] = await db
    .select({
      documentId: documentAssociations.documentId,
      fieldsSnapshot: documents.fieldsSnapshot,
    })
    .from(documentAssociations)
    .innerJoin(documents, eq(documents.id, documentAssociations.documentId))
    .where(
      and(
        eq(documentAssociations.workspaceId, session.workspaceId),
        eq(documentAssociations.targetType, OFFER_LETTER_TARGET_TYPE),
        eq(documentAssociations.targetId, offer.id),
      ),
    )
    .limit(1);
  if (!association) return { ok: false, error: t("letterNotFound") };
  if (!isSignableNativeFieldsSnapshot(association.fieldsSnapshot)) {
    return { ok: false, error: t("notReady") };
  }

  const [candidate] = await db
    .select({ firstName: candidates.firstName, lastName: candidates.lastName, email: candidates.email })
    .from(candidates)
    .where(and(eq(candidates.id, session.candidateId), eq(candidates.workspaceId, session.workspaceId), isNull(candidates.deletedAt)))
    .limit(1);
  if (!candidate) return { ok: false, error: t("candidateNotFound") };
  const signerName = [candidate.firstName, candidate.lastName].filter(Boolean).join(" ") || candidate.email || "Candidate";

  // What the signature evidence records about who signed and from where, the
  // same as the emailed signing link does.
  const requestHeaders = await headers();
  const ipAddress = resolveClientIp(requestHeaders) ?? null;
  const userAgent = requestHeaders.get("user-agent")?.slice(0, 300) ?? null;

  try {
    const envelope = await ensureNativeOfferEnvelope({
      workspaceId: session.workspaceId,
      offer: {
        id: offer.id,
        candidateId: offer.candidateId,
        title: offer.title,
        createdById: offer.createdById,
      },
      documentId: association.documentId,
      fieldsSnapshot: association.fieldsSnapshot,
    });
    const checked = validateVectorSaveInput(
      { vectorData: parsed.data.signatureVectorBase64 },
      await getTranslations("server.documents.signatureVector"),
    );
    if (!checked.ok) return { ok: false, error: checked.error };
    await finalizeNativeSignature({
      workspaceId: session.workspaceId,
      documentId: association.documentId,
      actorId: null,
      signerName,
      signerEmail: candidate.email ?? "",
      signatureVector: checked.vectorData,
      textValues: parsed.data.textValues,
      verification: "self_sign",
      consentAt: new Date(),
      consentVersion: ESIGN_CONSENT_VERSION,
      ipAddress,
      userAgent,
      existingEnvelopeId: envelope.envelopeId,
      existingRecipientId: envelope.recipientId,
      offerId: offer.id,
    });
  } catch (error) {
    log.error({ error, offerId: offer.id }, "native offer signature failed");
    // Internal messages are English and technical: show catalog copy instead.
    return {
      ok: false,
      error: error instanceof OfferDecisionError ? t("offerUnavailable") : t("signFailed"),
    };
  }

  revalidatePath(`/portal/applications/${offer.applicationId}`);
  return { ok: true };
}
