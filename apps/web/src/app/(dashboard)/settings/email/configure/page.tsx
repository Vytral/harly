import { getTranslations } from "next-intl/server";

import { PageHeader } from "@/components/ui/PageHeader";
import { EmailSettingsForm } from "@/features/workspaces/EmailSettingsCard";
import { getWorkspaceContext } from "@/features/workspaces/context";
import { requirePagePermission } from "@/features/workspaces/permissions-server";
import { getWorkspaceEmailStatus } from "@/lib/email/config";
import type { Metadata } from "next";
import { pageTitle } from "@/lib/page-title";

export const dynamic = "force-dynamic";

export function generateMetadata(): Promise<Metadata> {
  return pageTitle("pages.titles.emailSetup");
}

export default async function ConfigureEmailSettingsPage() {
  await requirePagePermission("settings:edit");
  const { organization } = await getWorkspaceContext();
  const status = await getWorkspaceEmailStatus(organization.id);
  const t = await getTranslations("pages.settingsEmailConfigure.page");
  const titles = await getTranslations("pages.titles");

  return (
    <div className="space-y-5">
      <PageHeader back={{ href: "/settings/email", label: t("emailSettings") }} title={titles("emailSetup")} />
      <EmailSettingsForm status={status} />
    </div>
  );
}
