import type { Metadata } from "next";

import { DeliveryLog } from "@/features/email-outbox/DeliveryLog";
import { SuppressionList } from "@/features/email-outbox/SuppressionList";
import { listDeliveryLog, listSuppressions } from "@/features/email-outbox/service";
import { getWorkspaceContext } from "@/features/workspaces/context";
import { requirePagePermission } from "@/features/workspaces/permissions-server";
import { pageTitle } from "@/lib/page-title";

export const dynamic = "force-dynamic";

export function generateMetadata(): Promise<Metadata> {
  return pageTitle("shell.settingsNav.emailLog");
}

export default async function DeliveryLogPage() {
  await requirePagePermission("settings:edit");
  const { organization } = await getWorkspaceContext();
  const [deliveryLog, suppressions] = await Promise.all([
    listDeliveryLog({ workspaceId: organization.id, filter: "all", page: 1 }),
    listSuppressions(organization.id),
  ]);

  return (
    <div className="space-y-6">
      <DeliveryLog initial={deliveryLog} />
      <SuppressionList initial={suppressions} />
    </div>
  );
}
