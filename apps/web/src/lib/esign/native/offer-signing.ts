import "server-only";

import { createHash, randomUUID } from "node:crypto";

import { and, eq, ne } from "drizzle-orm";

import {
  db,
  documentAssociations,
  documentVersions,
  documents,
  offers,
  signatureEnvelopes,
  signatureFields,
  signatureRecipients,
  type Offer,
} from "@harly/db";

import { getOfferRecipient, hashOfferTerms } from "@/features/offers/core";
import { storage } from "@/lib/storage";
import { createLogger } from "@/lib/logger";
import { buildOfferLetter } from "@/lib/esign/offer-letter";
import { discardOfferLetter } from "@/lib/esign/offer-cycle";
import { OFFER_LETTER_TARGET_TYPE } from "@harly/db/document-targets";
import { isSignableNativeFieldsSnapshot, type NativeSnapshotField } from "./fields";

const log = createLogger("native-offer-signing");

/** `esignSubmissionId` doubles as the provider-neutral correlation flag; native
 *  offers store this sentinel instead of a real DocuSeal submission id. */
const NATIVE_SUBMISSION_PREFIX = "native:";

export function isNativeOfferSubmission(esignSubmissionId: string | null): boolean {
  return !!esignSubmissionId?.startsWith(NATIVE_SUBMISSION_PREFIX);
}

function sha256(bytes: Buffer) {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Find (or create, idempotently) the native offer-letter document backing an
 * offer. The letter is a PDF baked from the offer's CURRENT terms: when the
 * terms changed since it was generated, the old letter (and any signature
 * request built on it) is discarded and a new one is produced, so what the
 * candidate signs always matches the offer.
 *
 * `carryFields` keeps the recruiter's field layout on the new letter (used when
 * only the respond-by date changed on an offer that is already out).
 */
export async function getOrCreateNativeOfferDocument(input: {
  workspaceId: string;
  offer: Offer;
  carryFields?: NativeSnapshotField[] | null;
  /**
   * Replace a stale letter even though the offer is not a draft. Only the
   * deadline extension sets this; otherwise a letter that is already out is
   * never touched.
   */
  regenerate?: boolean;
}): Promise<{ documentId: string; fieldsSnapshot: unknown } | null> {
  const termsHash = hashOfferTerms(input.offer);
  const [existing] = await db
    .select({
      documentId: documentAssociations.documentId,
      fieldsSnapshot: documents.fieldsSnapshot,
    })
    .from(documentAssociations)
    .innerJoin(documents, eq(documents.id, documentAssociations.documentId))
    .where(
      and(
        eq(documentAssociations.workspaceId, input.workspaceId),
        eq(documentAssociations.targetType, OFFER_LETTER_TARGET_TYPE),
        eq(documentAssociations.targetId, input.offer.id),
      ),
    )
    .limit(1);
  if (existing) {
    const mayReplace = input.offer.status === "draft" || input.regenerate === true;
    if (!mayReplace || input.offer.letterTermsHash === termsHash) {
      return {
        documentId: existing.documentId,
        fieldsSnapshot: existing.fieldsSnapshot,
      };
    }
    await discardOfferLetter({
      workspaceId: input.workspaceId,
      offerId: input.offer.id,
      reason: "terms_changed",
    });
  }

  const letter = await buildOfferLetter({ workspaceId: input.workspaceId, offer: input.offer });
  if (!letter) {
    log.warn({ offerId: input.offer.id }, "getOrCreateNativeOfferDocument: candidate has no email");
    return null;
  }
  const pdfBytes = letter.pdf;
  const checksum = sha256(pdfBytes);
  const name = `Offer — ${input.offer.title}.pdf`;
  const storageKey = `workspaces/${input.workspaceId}/offers/${randomUUID()}.pdf`;
  await storage.put(storageKey, pdfBytes, "application/pdf");

  try {
    return await db.transaction(async (tx) => {
      const [document] = await tx
        .insert(documents)
        .values({
          workspaceId: input.workspaceId,
          name,
          originalName: name,
          mimeType: "application/pdf",
          sizeBytes: pdfBytes.byteLength,
          checksum,
          storageKey,
          status: "active",
          signatureStatus: "unsigned",
          createdById: input.offer.createdById,
        })
        .returning({ id: documents.id });
      if (!document) throw new Error("Offer letter document could not be created.");
      await tx.insert(documentVersions).values({
        workspaceId: input.workspaceId,
        documentId: document.id,
        versionNumber: 1,
        storageKey,
        sizeBytes: pdfBytes.byteLength,
        checksum,
        uploadedById: input.offer.createdById,
        isCurrent: true,
      });
      await tx.insert(documentAssociations).values({
        workspaceId: input.workspaceId,
        documentId: document.id,
        targetType: OFFER_LETTER_TARGET_TYPE,
        targetId: input.offer.id,
      });

      let fieldsSnapshot: NativeSnapshotField[] | null = null;
      if (input.carryFields && isSignableNativeFieldsSnapshot(input.carryFields)) {
        const inserted = await tx
          .insert(signatureFields)
          .values(
            input.carryFields.map((field) => ({
              workspaceId: input.workspaceId,
              documentId: document.id,
              type: field.type,
              page: field.page,
              x: field.x,
              y: field.y,
              w: field.w,
              h: field.h,
              label: field.label ?? null,
              required: field.required ?? true,
              order: field.order ?? 0,
              createdById: input.offer.createdById,
            })),
          )
          .returning();
        fieldsSnapshot = inserted.map((field, index) => ({
          id: field.id,
          type: field.type as NativeSnapshotField["type"],
          page: field.page,
          x: field.x,
          y: field.y,
          w: field.w,
          h: field.h,
          label: field.label,
          required: field.required,
          order: field.order,
          ...(input.carryFields![index]?.recipientIndex !== undefined
            ? { recipientIndex: input.carryFields![index]!.recipientIndex }
            : {}),
        }));
        await tx
          .update(documents)
          .set({ fieldsSnapshot })
          .where(eq(documents.id, document.id));
      }

      await tx
        .update(offers)
        .set({
          esignSubmissionId: `${NATIVE_SUBMISSION_PREFIX}${document.id}`,
          letterTermsHash: termsHash,
          updatedAt: new Date(),
        })
        .where(and(eq(offers.id, input.offer.id), eq(offers.workspaceId, input.workspaceId)));
      return { documentId: document.id, fieldsSnapshot };
    });
  } catch (error) {
    await storage.delete(storageKey).catch(() => undefined);
    throw error;
  }
}

/**
 * Create the provider-neutral native envelope only after the recruiter has
 * frozen a signable field layout. The document is moved to `pending` here so
 * finalization can use the same conditional document transition as other
 * native signing flows.
 */
export async function ensureNativeOfferEnvelope(input: {
  workspaceId: string;
  offer: Pick<Offer, "id" | "candidateId" | "title" | "createdById">;
  documentId: string;
  fieldsSnapshot: unknown;
}): Promise<{ envelopeId: string; recipientId: string }> {
  if (!isSignableNativeFieldsSnapshot(input.fieldsSnapshot)) {
    throw new Error("Place at least one required signature field before sending the offer.");
  }

  const [existingEnvelope] = await db
    .select({ id: signatureEnvelopes.id })
    .from(signatureEnvelopes)
    .where(
      and(
        eq(signatureEnvelopes.workspaceId, input.workspaceId),
        eq(signatureEnvelopes.provider, "native"),
        eq(signatureEnvelopes.offerId, input.offer.id),
        ne(signatureEnvelopes.status, "voided"),
      ),
    )
    .limit(1);
  if (existingEnvelope) {
    const [existingRecipient] = await db
      .select({ id: signatureRecipients.id })
      .from(signatureRecipients)
      .where(
        and(
          eq(signatureRecipients.workspaceId, input.workspaceId),
          eq(signatureRecipients.envelopeId, existingEnvelope.id),
        ),
      )
      .limit(1);
    if (!existingRecipient) throw new Error("Native signing recipient could not be resolved.");
    return { envelopeId: existingEnvelope.id, recipientId: existingRecipient.id };
  }

  const recipient = await getOfferRecipient(input.workspaceId, input.offer.candidateId);
  const recipientEmail = recipient?.email;
  if (!recipientEmail) throw new Error("The candidate does not have an email address.");
  const signerName =
    [recipient.firstName, recipient.lastName].filter(Boolean).join(" ") || recipientEmail;
  const providerEnvelopeId = `${NATIVE_SUBMISSION_PREFIX}${input.documentId}`;

  return db.transaction(async (tx) => {
    const [lockedDocument] = await tx
      .select({ signatureStatus: documents.signatureStatus })
      .from(documents)
      .where(
        and(
          eq(documents.id, input.documentId),
          eq(documents.workspaceId, input.workspaceId),
        ),
      )
      .for("update")
      .limit(1);
    if (!lockedDocument || !["unsigned", "pending"].includes(lockedDocument.signatureStatus)) {
      throw new Error("This offer letter is no longer available for signing.");
    }

    const [racedEnvelope] = await tx
      .select({ id: signatureEnvelopes.id })
      .from(signatureEnvelopes)
      .where(
        and(
          eq(signatureEnvelopes.workspaceId, input.workspaceId),
          eq(signatureEnvelopes.provider, "native"),
          eq(signatureEnvelopes.offerId, input.offer.id),
          ne(signatureEnvelopes.status, "voided"),
        ),
      )
      .for("update")
      .limit(1);
    if (racedEnvelope) {
      const [racedRecipient] = await tx
        .select({ id: signatureRecipients.id })
        .from(signatureRecipients)
        .where(
          and(
            eq(signatureRecipients.workspaceId, input.workspaceId),
            eq(signatureRecipients.envelopeId, racedEnvelope.id),
          ),
        )
        .limit(1);
      if (!racedRecipient) throw new Error("Native signing recipient could not be resolved.");
      return { envelopeId: racedEnvelope.id, recipientId: racedRecipient.id };
    }

    const [envelope] = await tx
      .insert(signatureEnvelopes)
      .values({
        workspaceId: input.workspaceId,
        provider: "native",
        providerEnvelopeId,
        kind: "offer",
        status: "sent",
        offerId: input.offer.id,
        subject: input.offer.title,
        createdById: input.offer.createdById,
        sentAt: new Date(),
        fieldsSnapshot: input.fieldsSnapshot,
      })
      .returning({ id: signatureEnvelopes.id });
    if (!envelope) throw new Error("Native signature envelope could not be created.");

    const [savedRecipient] = await tx
      .insert(signatureRecipients)
      .values({
        workspaceId: input.workspaceId,
        envelopeId: envelope.id,
        providerRecipientId: `native:${randomUUID()}`,
        role: "signer",
        email: recipientEmail,
        name: signerName,
        clientUserId: input.offer.candidateId,
        status: "sent",
      })
      .returning({ id: signatureRecipients.id });
    if (!savedRecipient) throw new Error("Native signing recipient could not be created.");

    await tx
      .update(documents)
      .set({
        signatureStatus: "pending",
        signatureProvider: "native",
        signatureEnvelopeId: providerEnvelopeId,
        signatureEnvelopeRefId: envelope.id,
        signatureUrl: null,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(documents.id, input.documentId),
          eq(documents.workspaceId, input.workspaceId),
          eq(documents.signatureStatus, "unsigned"),
        ),
      );
    await tx
      .update(offers)
      .set({
        esignSubmissionId: providerEnvelopeId,
        signatureEnvelopeRefId: envelope.id,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(offers.workspaceId, input.workspaceId),
          eq(offers.id, input.offer.id),
        ),
      );

    return { envelopeId: envelope.id, recipientId: savedRecipient.id };
  });
}
