import { PortalOfferSignCard } from "@/features/portal/PortalOfferSignCard";
import { loadPortalOfferRequests } from "@/features/portal/requests";
import { hasRecordedSignature } from "@/lib/esign/offer-signature-state";

import { definePortalSection } from "./slot";

export const offerSection = definePortalSection({
  id: "offer",
  region: "main",
  order: 10,
  isVisible: ({ offer }) => Boolean(offer),
  // Our own records cover a candidate who comes back without `?signed=pending`,
  // the completed_redirect_url of the DocuSeal signing ceremony (the webhook
  // flips the offer status async).
  load: async ({ application, offer, searchParams, session, now }) => {
    const signedParam = searchParams["signed"];
    const signedPending =
      offer?.status === "sent" &&
      offer.signing === "docuseal" &&
      ((Array.isArray(signedParam) ? signedParam[0] : signedParam) === "pending" ||
        (offer.signatureEnvelopeRefId !== null &&
          (await hasRecordedSignature(session.workspaceId, offer.signatureEnvelopeRefId))));
    const requests = offer ? await loadPortalOfferRequests(session, application.id, now) : null;
    return { signedPending, requests };
  },
  Component: ({ context: { application, offer }, data: { signedPending, requests } }) =>
    offer ? (
      <PortalOfferSignCard
        applicationId={application.id}
        offer={{
          id: offer.id,
          // The query filters status to sent/accepted/declined/expired
          // (inArray); drizzle still infers the full enum, so narrow here.
          status: offer.status as "sent" | "accepted" | "declined" | "expired",
          title: offer.title,
          signing: offer.signing,
          esignSubmissionId: offer.esignSubmissionId,
          expiresAt: offer.expiresAt,
          salaryAmount: offer.salaryAmount,
          currency: offer.currency,
          salaryPeriod: offer.salaryPeriod,
          equity: offer.equity,
          startDate: offer.startDate,
          notes: offer.notes,
        }}
        isExpired={Boolean(offer.expiresAt && offer.expiresAt <= new Date())}
        signedPending={signedPending}
        requests={requests}
      />
    ) : null,
});
