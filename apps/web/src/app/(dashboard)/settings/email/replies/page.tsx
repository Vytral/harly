import { getTranslations } from "next-intl/server";

import { PageHeader } from "@/components/ui/PageHeader";
import { ReplyHandlingSettingsForm } from "@/features/workspaces/ReplyHandlingSettingsCard";
import { getWorkspaceContext } from "@/features/workspaces/context";
import { requirePagePermission } from "@/features/workspaces/permissions-server";
import { getWorkspaceInboundEmailStatus } from "@/lib/email/config";
import { getMailboxStatus } from "@/lib/mailbox/config";
import { getHarlyPublicOrigin } from "@/lib/public-origin";
import type { Metadata } from "next";
import { pageTitle } from "@/lib/page-title";

export const dynamic = "force-dynamic";

export function generateMetadata(): Promise<Metadata> {
  return pageTitle("pages.titles.replyRouting");
}

export default async function ConfigureReplyHandlingPage() {
  await requirePagePermission("settings:edit");
  const { organization } = await getWorkspaceContext();
  const [mailboxStatus, inboundStatus] = await Promise.all([
    getMailboxStatus(organization.id),
    getWorkspaceInboundEmailStatus(organization.id),
  ]);
  const t = await getTranslations("pages.settingsEmailReplies.page");
  const titles = await getTranslations("pages.titles");

  const initialMode = mailboxStatus.enabled || (!inboundStatus.enabled && mailboxStatus.configured)
    ? "mailbox"
    : "threaded";

  return (
    <div className="space-y-5">
      <PageHeader back={{ href: "/settings/email", label: t("emailSettings") }} title={titles("replyRouting")} />
      <ReplyHandlingSettingsForm
        mailboxStatus={mailboxStatus}
        inboundStatus={inboundStatus}
        workspaceId={organization.id}
        initialMode={initialMode}
        appUrl={getHarlyPublicOrigin()}
      />
    </div>
  );
}
