import "server-only";

import { and, eq, inArray, isNull } from "drizzle-orm";

import {
  db,
  documentAssociations,
  documents,
  offers,
  signatureEnvelopes,
  signatureRecipients,
  type Offer,
} from "@harly/db";

import {
  archiveSubmissionIdempotent,
  createSubmissionFromHtml,
  freshEsignContext,
  type CreateSubmissionFromHtmlInput,
  type DocusealSubmitter,
} from "@/lib/esign/client";
import { createLogger } from "@/lib/logger";
import { getWorkspaceEsignConfig } from "@/lib/esign/config";
import { getHarlyPublicOrigin } from "@/lib/public-origin";
import { hashOfferTerms } from "@/features/offers/core";
import { discardOfferLetter } from "./offer-cycle";
import { buildOfferLetter, OFFER_SIGNER_ROLE } from "./offer-letter";

export { OFFER_SIGNER_ROLE };

const log = createLogger("esign-offer-signing");

/**
 * DocuSeal offer flow: build the offer letter as HTML (no PDF render dep),
 * create a DocuSeal submission with the candidate as an embedded signer
 * (send_email: false — the offer email drives delivery, signing happens in the
 * candidate portal), and wire the completed-redirect back to the portal. The
 * `submission.completed` webhook downloads the signed PDF and attaches it to the
 * candidate.
 */

/** MIME types DocuSeal can sign — used to filter attached-doc conflict checks. */
const SIGNABLE_MIME = new Set([
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "image/png",
  "image/jpeg",
]);

/**
 * Revoke the signing ceremony of a sent offer before it is withdrawn: archives
 * the DocuSeal submission, and is a no-op (returns true) for native offers,
 * whose envelope is voided by the withdraw transaction itself.
 */
export async function revokeOfferSigning(input: {
  workspaceId: string;
  esignSubmissionId: string | null;
}): Promise<boolean> {
  if (!input.esignSubmissionId || input.esignSubmissionId.startsWith("native:")) {
    return true;
  }
  const ctx = await freshEsignContext(input.workspaceId);
  if (!ctx) return false;
  return archiveSubmissionIdempotent(ctx, input.esignSubmissionId);
}

/**
 * Create a DocuSeal submission for an offer and persist the submission id on the
 * offer row. Returns the submission id, or null when e-signature is not
 * configured / not the selected channel (caller falls back to email-only).
 */
export async function createOfferEnvelope(input: {
  workspaceId: string;
  offer: Offer;
}): Promise<string | null> {
  const termsHash = hashOfferTerms(input.offer);
  if (input.offer.esignSubmissionId) {
    if (input.offer.letterTermsHash === termsHash) {
      return input.offer.esignSubmissionId;
    }
    // The signature request was generated from older terms: replace it so the
    // candidate can only ever sign what the offer currently says.
    await discardOfferLetter({
      workspaceId: input.workspaceId,
      offerId: input.offer.id,
      reason: "terms_changed",
    });
  }
  const config = await getWorkspaceEsignConfig(input.workspaceId);
  if (!config || config.offerSignatureChannel !== "esign") {
    return null;
  }

  const ctx = await freshEsignContext(input.workspaceId);
  if (!ctx) {
    log.warn(
      { workspaceId: input.workspaceId, offerId: input.offer.id },
      "createOfferEnvelope: DocuSeal not connected",
    );
    return null;
  }

  const letter = await buildOfferLetter({ workspaceId: input.workspaceId, offer: input.offer });
  if (!letter) {
    log.warn({ offerId: input.offer.id }, "createOfferEnvelope: candidate has no email");
    return null;
  }
  const { html, candidateName, recipientEmail } = letter;

  // Attached ATS documents ride along in the same submission as extra PDF pages
  // are NOT supported by /submissions/html; the offer letter is the sole doc for
  // the offer flow. Attached documents keep their own signing via the Documents
  // hub. Guard against sending a doc that already has an active envelope.
  const attachedDocuments = await db
    .select({
      id: documents.id,
      mimeType: documents.mimeType,
      signatureStatus: documents.signatureStatus,
    })
    .from(documentAssociations)
    .innerJoin(documents, eq(documents.id, documentAssociations.documentId))
    .where(
      and(
        eq(documentAssociations.workspaceId, input.workspaceId),
        eq(documentAssociations.targetType, "offer"),
        eq(documentAssociations.targetId, input.offer.id),
        eq(documents.workspaceId, input.workspaceId),
        eq(documents.status, "active"),
      ),
    );
  const signableAttachments = attachedDocuments.filter((d) => SIGNABLE_MIME.has(d.mimeType));
  if (signableAttachments.some((d) => ["signed", "pending"].includes(d.signatureStatus))) {
    throw new Error("One or more attached documents already has an active signature request.");
  }

  const returnUrl = `${getHarlyPublicOrigin()}/portal/applications/${input.offer.applicationId}?signed=pending`;

  const submissionInput: CreateSubmissionFromHtmlInput = {
    name: `Offer — ${input.offer.title}`,
    // The offer email is the delivery mechanism; the candidate signs in-portal.
    send_email: false,
    ...(input.offer.expiresAt
      ? { expire_at: toDocusealDate(input.offer.expiresAt) }
      : {}),
    documents: [{ name: "Offer", html }],
    submitters: [
      {
        role: OFFER_SIGNER_ROLE,
        email: recipientEmail,
        name: candidateName,
        external_id: input.offer.candidateId,
        send_email: false,
        completed_redirect_url: returnUrl,
        metadata: {
          offerId: input.offer.id,
          workspaceId: input.workspaceId,
          candidateId: input.offer.candidateId,
        },
      },
    ],
  };

  const submission = await createSubmissionFromHtml(ctx, submissionInput);
  const submissionId = String(submission.id);
  const signer = pickSigner(submission.submitters, OFFER_SIGNER_ROLE);
  if (!signer) throw new Error("DocuSeal returned no offer signer.");

  try {
    await db.transaction(async (tx) => {
      const [signatureEnvelope] = await tx
        .insert(signatureEnvelopes)
        .values({
          workspaceId: input.workspaceId,
          provider: "docuseal",
          providerEnvelopeId: submissionId,
          kind: "offer",
          status: "sent",
          offerId: input.offer.id,
          subject: submissionInput.name,
          createdById: input.offer.createdById,
          sentAt: new Date(),
        })
        .returning({ id: signatureEnvelopes.id });
      if (!signatureEnvelope) throw new Error("Signature envelope could not be saved.");

      await tx.insert(signatureRecipients).values({
        workspaceId: input.workspaceId,
        envelopeId: signatureEnvelope.id,
        providerRecipientId: String(signer.id),
        role: "signer",
        email: recipientEmail,
        name: candidateName,
        routingOrder: 1,
        clientUserId: input.offer.candidateId,
        // Bearer signing URLs are never persisted. The portal obtains one from
        // a freshly verified provider response for each signing attempt.
        signingUrl: null,
        status: "sent",
      });

      const [updated] = await tx
        .update(offers)
        .set({
          esignSubmissionId: submissionId,
          signatureEnvelopeRefId: signatureEnvelope.id,
          letterTermsHash: termsHash,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(offers.workspaceId, input.workspaceId),
            eq(offers.id, input.offer.id),
            // An offer gets a fresh request when its deadline is extended.
            inArray(offers.status, ["draft", "sent", "expired"]),
            isNull(offers.esignSubmissionId),
          ),
        )
        .returning({ id: offers.id });
      if (!updated) {
        throw new Error("Offer changed while its signature request was being created.");
      }
    });
  } catch (error) {
    const archived = await archiveSubmissionIdempotent(ctx, submissionId);
    if (!archived) {
      log.error(
        { error, submissionId, offerId: input.offer.id },
        "DocuSeal submission compensation failed; reconciliation is required",
      );
    }
    throw error;
  }

  return submissionId;
}

/** DocuSeal expects `YYYY-MM-DD HH:mm:ss UTC` for expire_at. */
function toDocusealDate(value: Date): string {
  return `${value.toISOString().slice(0, 19).replace("T", " ")} UTC`;
}

export function pickSigner(
  submitters: DocusealSubmitter[],
  role: string,
): DocusealSubmitter | undefined {
  return (
    submitters.find((s) => s.role?.toLowerCase() === role.toLowerCase()) ??
    submitters[0]
  );
}

export function signerSigningUrl(
  baseUrl: string,
  signer: DocusealSubmitter | undefined,
): string | null {
  if (!signer) return null;
  if (signer.embed_src) return signer.embed_src;
  if (signer.slug) return `${baseUrl}/s/${signer.slug}`;
  return null;
}
