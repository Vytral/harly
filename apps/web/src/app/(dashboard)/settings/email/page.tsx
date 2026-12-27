import { EmailSettingsCard } from "@/features/workspaces/EmailSettingsCard";
import { ReplyHandlingSettingsCard } from "@/features/workspaces/ReplyHandlingSettingsCard";
import { getWorkspaceContext } from "@/features/workspaces/context";
import { requirePagePermission } from "@/features/workspaces/permissions-server";
import {
  getWorkspaceEmailStatus,
  getWorkspaceInboundEmailStatus,
} from "@/lib/email/config";
import { getMailboxStatus } from "@/lib/mailbox/config";
import { DeliveryLog } from "@/features/email-outbox/DeliveryLog";
import { SuppressionList } from "@/features/email-outbox/SuppressionList";
import { listDeliveryLog, listSuppressions } from "@/features/email-outbox/service";
import type { Metadata } from "next";
import { pageTitle } from "@/lib/page-title";

export const dynamic = "force-dynamic";

export function generateMetadata(): Promise<Metadata> {
  return pageTitle("shell.settingsNav.email");
}

export default async function EmailSettingsPage() {
  await requirePagePermission("settings:edit");
  const { organization, role } = await getWorkspaceContext();
  const [status, inboundStatus, mailboxStatus, deliveryLog, suppressions] = await Promise.all([
    getWorkspaceEmailStatus(organization.id),
    getWorkspaceInboundEmailStatus(organization.id),
    getMailboxStatus(organization.id),
    listDeliveryLog({ workspaceId: organization.id, filter: "all", page: 1 }),
    listSuppressions(organization.id),
  ]);
  const canEdit = role === "owner" || role === "admin";

  return (
    <div className="space-y-6">
      <EmailSettingsCard status={status} canEdit={canEdit} />
      <ReplyHandlingSettingsCard
        mailboxStatus={mailboxStatus}
        inboundStatus={inboundStatus}
        canEdit={canEdit}
      />
      <DeliveryLog initial={deliveryLog} />
      <SuppressionList initial={suppressions} />
    </div>
  );
}
