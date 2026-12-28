import type { Metadata } from "next";

import { TeamDefaultsCard } from "@/features/comms/TeamDefaultsCard";
import { getTeamNotificationDefaults } from "@/features/comms/team-defaults";
import { MovedRow } from "@/features/settings/Moved";
import { requirePagePermission } from "@/features/workspaces/permissions-server";
import { pageTitle } from "@/lib/page-title";
import { getTranslations } from "next-intl/server";

export const dynamic = "force-dynamic";

export function generateMetadata(): Promise<Metadata> {
  return pageTitle("shell.settingsNav.notifications");
}

/** The workspace's defaults; what each person receives stays in their account. */
export default async function NotificationSettingsPage() {
  await requirePagePermission("settings:edit");
  const [defaults, t] = await Promise.all([getTeamNotificationDefaults(), getTranslations("pages.settingsMoved")]);

  return (
    <div className="space-y-6">
      <TeamDefaultsCard initial={defaults} />
      <MovedRow href="/account#notifications">{t("ownNotifications")}</MovedRow>
    </div>
  );
}
