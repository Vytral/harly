import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { isDemoMode } from "@harly/config";

import { listWorkflowStats } from "@/features/automations/activity/data";
import { WhyNot } from "@/features/automations/explain/ui/WhyNot";
import { resolveSearchActor } from "@/features/search/workspace-search";
import { requirePagePermission } from "@/features/workspaces/permissions-server";
import { pageTitle } from "@/lib/page-title";

export const dynamic = "force-dynamic";

export function generateMetadata(): Promise<Metadata> {
  return pageTitle("features.automations.explain.whyNot.title");
}

export default async function WhyNotPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (isDemoMode()) redirect("/dashboard/automations");
  await requirePagePermission("automations:manage");
  const params = await searchParams;
  const one = (key: string) => {
    const value = params[key];
    return (Array.isArray(value) ? value[0] : value) || undefined;
  };
  const stats = await listWorkflowStats(await resolveSearchActor());
  return (
    <WhyNot
      workflows={stats.map(({ id, name }) => ({ id, name }))}
      initial={{ workflowId: one("workflow"), candidateId: one("candidate"), applicationId: one("application") }}
    />
  );
}
