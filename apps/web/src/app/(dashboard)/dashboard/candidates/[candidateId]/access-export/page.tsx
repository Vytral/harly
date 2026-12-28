import Link from "next/link";
import type { Route } from "next";

import { Callout } from "@/components/ui/callout";
import { PageHeader } from "@/components/ui/PageHeader";
import { AccessExportReview } from "@/features/privacy/access-export/AccessExportReview";
import { getAccessExportOverview } from "@/features/privacy/access-export/service";
import { requirePagePermission } from "@/features/workspaces/permissions-server";
import { getTranslations } from "@/i18n/server";
import { pageTitle } from "@/lib/page-title";

export function generateMetadata() {
  return pageTitle("pages.titles.accessExport");
}

export default async function AccessExportPage({ params }: { params: Promise<{ candidateId: string }> }) {
  const { candidateId } = await params;
  // First, so that a refusal is recorded before the guard sends the member away.
  // The data function decides who may see this candidate's export, and says why not.
  const overview = await getAccessExportOverview(candidateId);
  await requirePagePermission("dsar:export");
  const t = await getTranslations("features.privacy.accessExport");
  const profile = `/dashboard/candidates/${candidateId}` as Route;

  return (
    <div className="mx-auto w-full max-w-4xl space-y-6">
      <PageHeader
        back={{ href: overview.ok || overview.reason !== "not_found" ? profile : ("/dashboard/candidates" as Route), label: t("back") }}
        title={t("title")}
        description={overview.ok ? t("description", { name: overview.candidateName }) : undefined}
      />
      {overview.ok ? (
        <AccessExportReview candidateId={candidateId} overview={overview} />
      ) : (
        <Callout tone="warning" title={t("refusals.title")}>
          <p>{t(`refusals.${overview.reason}`)}</p>
          {overview.reason === "merged" ? (
            <Link
              href={`/dashboard/candidates/${overview.survivorId}/access-export` as Route}
              className="mt-2 inline-block font-medium underline underline-offset-2"
            >
              {t("refusals.openSurvivor")}
            </Link>
          ) : null}
        </Callout>
      )}
    </div>
  );
}
