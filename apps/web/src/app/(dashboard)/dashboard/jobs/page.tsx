import Link from "next/link";
import { Briefcase, Plus, Trash2 } from "lucide-react";

import { EmptyState } from "@/components/ui/empty-state";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/PageHeader";
import {
  listJobsWithStats,
  listTrashedJobs,
} from "@/features/jobs/data";
import { JobsTable } from "@/features/jobs/JobsTable";
import { JobIdentity } from "@/features/jobs/JobIdentity";
import { TrashJobActions } from "@/features/jobs/TrashJobActions";
import { can, requirePagePermission } from "@/features/workspaces/permissions-server";
import { getWorkspaceContext } from "@/features/workspaces/context";
import { getPublicBoardBase } from "@/lib/public-urls";
import { getTranslations } from "next-intl/server";

export const dynamic = "force-dynamic";

type JobsPageProps = {
  searchParams: Promise<{ view?: string }>;
};

export default async function DashboardJobsPage({ searchParams }: JobsPageProps) {
  const t = await getTranslations("jobs.list");
  await requirePagePermission("jobs:view");
  const { view } = await searchParams;
  const isTrash = view === "trash";

  const [jobs, trashed, { organization: workspace }, canEdit, canCreate, canDelete, canReject] =
    await Promise.all([
      listJobsWithStats(),
      listTrashedJobs(),
      getWorkspaceContext(),
      can("jobs:edit"),
      can("jobs:create"),
      can("jobs:delete"),
      can("candidates:reject"),
    ]);

  return (
    <div className="space-y-5">
      {isTrash ? (
        <PageHeader back={{ href: "/dashboard/jobs", label: t("title") }} title={t("trash")} />
      ) : (
        <PageHeader
          title={t("title")}
          actions={
            <>
              <Button asChild variant="ghost">
                <Link href="/dashboard/jobs?view=trash">
                  <Trash2 className="size-4" />
                  {t("trash")}
                  <span className="tabular-nums text-faint-ink">{trashed.length}</span>
                </Link>
              </Button>
              {canCreate ? (
                <Button asChild>
                  <Link href="/dashboard/jobs/new">
                    <Plus className="size-4" />
                    {t("create")}
                  </Link>
                </Button>
              ) : null}
            </>
          }
        />
      )}

      {isTrash ? (
        trashed.length > 0 ? (
          <Card className="gap-0 divide-y divide-hairline overflow-hidden py-0">
            {trashed.map((job) => (
              <div key={job.id} className="flex items-center justify-between gap-3 px-4 py-3.5 sm:px-5">
                <JobIdentity title={job.title} department={job.department} location={job.location} deletedAt={job.deletedAt} muted />
                <TrashJobActions jobId={job.id} jobTitle={job.title} canDelete={canDelete} />
              </div>
            ))}
          </Card>
        ) : (
          <EmptyState
            icon={Trash2}
            title={t("trashEmptyTitle")}
            description={t("trashEmptyDescription")}
          />
        )
      ) : jobs.length > 0 ? (
        <JobsTable
          jobs={jobs}
          boardBase={await getPublicBoardBase(workspace.slug)}
          permissions={{ canEdit, canCreate, canDelete, canReject }}
        />
      ) : (
        <EmptyState
          icon={Briefcase}
          title={t("emptyTitle")}
          description={t("emptyDescription")}
          action={canCreate ? { href: "/dashboard/jobs/new", label: t("create") } : undefined}
        />
      )}
    </div>
  );
}
