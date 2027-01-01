import { candidateWithdrawalEnabled, hasAcceptedOffer } from "@/features/portal/withdraw";
import { PortalWithdraw } from "@/features/portal/PortalWithdraw";

import { definePortalSection } from "./slot";

/**
 * Last on the page. Offered on whatever the candidate sees as in progress, so a
 * held rejection looks like any other application here.
 */
export const withdrawSection = definePortalSection({
  id: "withdraw",
  region: "aside",
  order: 90,
  // Stays in place once withdrawn, so that the confirmation can be read.
  isVisible: ({ status }) => status === "active" || status === "withdrawn",
  load: async ({ application, session, status }) =>
    status === "active" &&
    (await candidateWithdrawalEnabled(session.workspaceId)) &&
    !(await hasAcceptedOffer(session.workspaceId, application.id)),
  Component: ({ context: { application, company, offer }, data: available }) => (
    <PortalWithdraw
      available={available}
      applicationId={application.id}
      jobTitle={application.jobTitle}
      company={company}
      offerPending={offer?.status === "sent"}
    />
  ),
});
