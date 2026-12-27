import Link from "next/link";
import { getTranslations } from "next-intl/server";

import { Button } from "@/components/ui/button";
import {
  ChevronLeftIcon,
} from "lucide-react";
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

  const initialMode = mailboxStatus.enabled || (!inboundStatus.enabled && mailboxStatus.configured)
    ? "mailbox"
    : "threaded";

  return (
    <div className="space-y-5">
      <Button asChild variant="ghost" size="sm" className="-ml-3 w-fit">
        <Link href="/settings/email">
          <ChevronLeftIcon className="size-4" />
          {t("emailSettings")}
        </Link>
      </Button>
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
