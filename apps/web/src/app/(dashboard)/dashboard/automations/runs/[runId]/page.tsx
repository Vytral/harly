import { eq, sql } from "drizzle-orm";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import type { Metadata } from "next";

import { ApiError } from "@harly/api";
import { isDemoMode } from "@harly/config";
import { db, member, user } from "@harly/db";

import { getRunDetail } from "@/features/automations/activity/data";
import { RunPage } from "@/features/automations/activity/ui/RunLoader";
import { resolveSearchActor } from "@/features/search/workspace-search";
import { requirePagePermission } from "@/features/workspaces/permissions-server";
import { getTranslations } from "@/i18n/server";
import { pageTitle } from "@/lib/page-title";

export const dynamic = "force-dynamic";

export function generateMetadata(): Promise<Metadata> {
  return pageTitle("pages.titles.automationRun");
}

export default async function AutomationRunPage({ params }: { params: Promise<{ runId: string }> }) {
  if (isDemoMode()) redirect("/dashboard/automations");

  const [{ runId }, workspace] = await Promise.all([params, requirePagePermission("automations:manage")]);
  const detail = await getRunDetail(await resolveSearchActor(), runId).catch((error) => {
    if (error instanceof ApiError && error.code === "not_found") notFound();
    throw error;
  });
  const members = await db
    .select({ id: user.id, name: sql<string>`coalesce(nullif(${user.name}, ''), ${user.email})` })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(eq(member.organizationId, workspace.organization.id))
    .orderBy(user.name)
    .limit(50);
  const t = await getTranslations("features.automations.activity.detail");

  return (
    <div className="w-full max-w-3xl space-y-4">
      <Link
        href="/dashboard/automations?tab=activity"
        className="inline-block rounded text-small text-soft-ink underline underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
      >
        {t("back")}
      </Link>
      <RunPage detail={detail} members={members} />
    </div>
  );
}
