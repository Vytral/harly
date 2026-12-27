import { listDocumentRequestsForPortal } from "@/features/documents/requests-data";
import { PortalDocumentRequestsCard } from "@/features/portal/PortalDocumentRequestsCard";

import { definePortalSection } from "./slot";

/** Documents the recruiter asked this candidate to upload for this application. */
export const documentsSection = definePortalSection({
  id: "documents",
  region: "main",
  order: 20,
  load: ({ application, session }) =>
    listDocumentRequestsForPortal({
      workspaceId: session.workspaceId,
      candidateId: session.candidateId,
      applicationIds: [application.id],
    }),
  hasContent: (requests) => requests.length > 0,
  Component: ({ data: requests }) => (
    <div id="documents" className="scroll-mt-24">
      <PortalDocumentRequestsCard requests={requests} />
    </div>
  ),
});
