import { NextResponse, type NextRequest } from "next/server";
import { cookies } from "next/headers";
import { and, desc, eq, inArray } from "drizzle-orm";

import { db, documentAssociations, documents, offers } from "@harly/db";
import { PORTAL_SESSION_COOKIE, resolvePortalSession } from "@/lib/portal-auth";
import { isNativeOfferSubmission } from "@/lib/esign/native/offer-signing";
import { OFFER_LETTER_TARGET_TYPE } from "@harly/db/document-targets";
import { buildOfferLetter } from "@/lib/esign/offer-letter";
import { storage } from "@/lib/storage";
import { createLogger } from "@/lib/logger";

export const runtime = "nodejs";
const log = createLogger("api-portal-offer-letter");

/** Offers the candidate has seen: drafts, approvals and withdrawn offers stay private. */
const VISIBLE_STATUSES = ["sent", "accepted", "declined", "expired"] as const;

/**
 * The offer letter for the candidate who owns the offer, whatever the delivery
 * channel:
 *  - a native letter streams the stored PDF (the SIGNED copy once accepted);
 *  - a DocuSeal offer that was accepted streams the signed copy saved to the
 *    documents hub;
 *  - everything else (plain email channel, or not yet signed) is rendered from
 *    the offer's current terms.
 * `?download=1` makes it a download instead of an inline preview. The storage
 * key is never exposed; access resolves strictly portal session -> offer.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ offerId: string }> },
) {
  try {
    const token = (await cookies()).get(PORTAL_SESSION_COOKIE)?.value;
    const session = token ? await resolvePortalSession(token) : null;
    if (!session) {
      return NextResponse.json({ error: "Not authenticated." }, { status: 401 });
    }

    const { offerId } = await params;
    const [offer] = await db
      .select()
      .from(offers)
      .where(
        and(
          eq(offers.id, offerId),
          eq(offers.workspaceId, session.workspaceId),
          eq(offers.candidateId, session.candidateId),
          inArray(offers.status, [...VISIBLE_STATUSES]),
        ),
      )
      .limit(1);
    if (!offer) {
      return NextResponse.json({ error: "Offer not found." }, { status: 404 });
    }

    let stored: { storageKey: string; mimeType: string; name: string } | null = null;
    if (isNativeOfferSubmission(offer.esignSubmissionId)) {
      [stored = null] = await db
        .select({
          storageKey: documents.storageKey,
          mimeType: documents.mimeType,
          name: documents.name,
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
    } else if (offer.status === "accepted" && offer.esignSubmissionId) {
      [stored = null] = await db
        .select({
          storageKey: documents.storageKey,
          mimeType: documents.mimeType,
          name: documents.name,
        })
        .from(documentAssociations)
        .innerJoin(documents, eq(documents.id, documentAssociations.documentId))
        .where(
          and(
            eq(documentAssociations.workspaceId, session.workspaceId),
            eq(documentAssociations.targetType, "offer"),
            eq(documentAssociations.targetId, offer.id),
            eq(documents.signatureStatus, "signed"),
          ),
        )
        .orderBy(desc(documents.createdAt))
        .limit(1);
    }

    let bytes: Buffer;
    let mimeType = "application/pdf";
    let name = `Offer — ${offer.title}.pdf`;
    if (stored) {
      bytes = await storage.read(stored.storageKey);
      mimeType = stored.mimeType;
      name = stored.name;
    } else {
      const letter = await buildOfferLetter({ workspaceId: session.workspaceId, offer });
      if (!letter) {
        return NextResponse.json({ error: "Offer letter not found." }, { status: 404 });
      }
      bytes = letter.pdf;
    }

    const disposition = request.nextUrl.searchParams.get("download") === "1" ? "attachment" : "inline";
    return new Response(bytes as unknown as BodyInit, {
      headers: {
        "Content-Type": mimeType,
        "Content-Length": String(bytes.byteLength),
        "Content-Disposition": `${disposition}; filename*=UTF-8''${encodeURIComponent(name)}`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    log.error(error, "Offer letter request failed.");
    return NextResponse.json({ error: "Could not load offer letter." }, { status: 503 });
  }
}
