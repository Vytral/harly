import { listPortalMessages } from "@/features/portal/messages";
import { PortalMessages } from "@/features/portal/PortalMessages";

import { definePortalSection } from "./slot";

/** Questions to the team, and the answers. Absent unless the workspace offers it. */
export const messagesSection = definePortalSection({
  id: "messages",
  region: "main",
  order: 40,
  load: ({ application, session }) => listPortalMessages(session, application.id),
  hasContent: (conversation) => conversation !== null,
  Component: ({ context: { application, company }, data }) => (
    <PortalMessages applicationId={application.id} company={company} initial={data!} />
  ),
});
