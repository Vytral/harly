import "server-only";

import { eq } from "drizzle-orm";

import { db, workspaceSettings } from "@harly/db";

import { getPortalAuthMethods } from "@/lib/portal-auth-methods";
import { PORTAL_METHOD_KEYS } from "@/lib/portal-auth-methods-core";
import { getWorkspaceEmailSender } from "@/lib/email";
import { getHarlyPublicOrigin } from "@/lib/public-origin";

import { portalTakenByAnotherWorkspace } from "./enablement";
import { isLocalAddress, type PortalOverview } from "./overview-model";

/** What this workspace's candidates would get, read from what is really set. */
export async function getPortalOverview(workspaceId: string): Promise<PortalOverview> {
  const [[row], methods, sender, takenByAnother] = await Promise.all([
    db
      .select({
        enabled: workspaceSettings.candidatePortalEnabled,
        answeredAt: workspaceSettings.candidatePortalPromptAnsweredAt,
        showStatus: workspaceSettings.portalShowApplicationStatus,
        messages: workspaceSettings.candidateMessagesEnabled,
        withdraw: workspaceSettings.candidateWithdrawEnabled,
      })
      .from(workspaceSettings)
      .where(eq(workspaceSettings.organizationId, workspaceId))
      .limit(1),
    getPortalAuthMethods(workspaceId),
    getWorkspaceEmailSender(workspaceId).catch(() => null),
    portalTakenByAnotherWorkspace(workspaceId),
  ]);
  const address = `${getHarlyPublicOrigin()}/portal`;
  return {
    enabled: row?.enabled ?? false,
    answered: Boolean(row?.answeredAt),
    takenByAnother,
    emailReady: Boolean(sender),
    address,
    addressIsLocal: isLocalAddress(address),
    // A passkey is added after signing in another way, so it is not a way in.
    methods: PORTAL_METHOD_KEYS.filter((key) => key !== "passkey" && methods.details[key].available),
    showStatus: row?.showStatus ?? true,
    messages: row?.messages === true,
    withdraw: row?.withdraw === true,
  };
}
