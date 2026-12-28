import Link from "next/link";
import { getTranslations } from "next-intl/server";

import { Button } from "@/components/ui/button";
import {
  ChevronLeftIcon,
} from "lucide-react";
import { AiSettingsForm } from "@/features/workspaces/AiSettingsCard";
import { getWorkspaceContext } from "@/features/workspaces/context";
import { requirePagePermission } from "@/features/workspaces/permissions-server";
import { getWorkspaceAiStatus } from "@/lib/ai/config";
import { isLocalLlmAllowed } from "@/lib/ai/local-llm";
import { runsOnWorkers } from "@/lib/ai/official-endpoints";
import type { Metadata } from "next";
import { pageTitle } from "@/lib/page-title";

export const dynamic = "force-dynamic";

export function generateMetadata(): Promise<Metadata> {
  return pageTitle("pages.titles.aiProvider");
}

export default async function ConfigureAiSettingsPage() {
  await requirePagePermission("settings:edit");
  const { organization } = await getWorkspaceContext();
  const status = await getWorkspaceAiStatus(organization.id);
  const t = await getTranslations("pages.settingsAiConfigure.page");

  return (
    <div className="space-y-5">
      <Button asChild variant="ghost" size="sm" className="-ml-3 w-fit">
        <Link href="/settings/ai">
          <ChevronLeftIcon className="size-4" />
          {t("backToAiSettings")}
        </Link>
      </Button>
      <AiSettingsForm status={status} allowLocalLlm={isLocalLlmAllowed()} onWorkers={runsOnWorkers()} />
    </div>
  );
}
