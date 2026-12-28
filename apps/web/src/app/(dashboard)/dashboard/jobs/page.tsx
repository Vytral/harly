import Link from "next/link";
import type { Route } from "next";
import { Briefcase, Plus, Trash2 } from "lucide-react";

import { EmptyState } from "@/components/ui/empty-state";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { StatTile } from "@/components/ui/stat-tile";
import { StatusPill } from "@/components/ui/status-pill";
import { listJobsToApprove } from "@/features/jobs/approval-queue";
import { resolveSearchActor } from "@/features/search/workspace-search";
import {
  listJobsWithStats,
  listTrashedJobs,
} from "@/features/jobs/data";
import { JobsTable } from "@/features/jobs/JobsTable";
import { JobIdentity } from "@/features/jobs/JobIdentity";
import { TrashJobActions } from "@/features/jobs/TrashJobActions";
import { cn } from "@/lib/utils";
import { can, requirePagePermission } from "@/features/workspaces/permissions-server";
import { getWorkspaceContext } from "@/features/workspaces/context";
import { getPublicBoardBase } from "@/lib/public-urls";
import { getTranslations } from "next-intl/server";
import type { Metadata } from "next";
import { pageTitle } from "@/lib/page-title";

export const dynamic = "force-dynamic";

type JobsPageProps = {
  searchParams: Promise<{ view?: string }>;
};

export function generateMetadata(): Promise<Metadata> {
  return pageTitle("shell.nav.jobs");
}

export default async function DashboardJobsPage({ searchParams }: JobsPageProps) {
  const t = await getTranslations("jobs.list");
  await requirePagePermission("jobs:view");
  const { view } = await searchParams;
  const isTrash = view === "trash";
  const isApproval = view === "approval";
  const toApprove = await listJobsToApprove(await resolveSearchActor());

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

  const openRoles = jobs.filter((j) => j.status === "open").length;
  const draftRoles = jobs.filter((j) => j.status === "draft").length;
  const closedRoles = jobs.filter((j) => j.status === "closed").length;
  const totalApplicants = jobs.reduce((sum, j) => sum + j.applicants, 0);
  const newApplicants = jobs.reduce((sum, j) => sum + j.newApplicants, 0);

  return (
    <div className="space-y-5">
      {/* Title row. Rendered here (not by the shell) because it carries the
          page action; the Jobs nav item's shellTitle flag must be off. */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-page text-near-ink">
          {t("title")}
        </h1>
        {canCreate ? (
          <Button asChild>
            <Link href="/dashboard/jobs/new">
              <Plus className="size-4" />
              {t("create")}
            </Link>
          </Button>
        ) : null}
      </div>

      {!isTrash && !isApproval && jobs.length > 0 ? (
        <Card className="p-3">
          <section
            aria-label={t("overview")}
            className="grid grid-cols-2 gap-2 lg:grid-cols-4"
          >
            <StatTile
              label={<StatusPill tone="neutral">{t("draft")}</StatusPill>}
              value={draftRoles}
              muted={draftRoles === 0}
              hint={t("notPublished")}
            />
            <StatTile
              label={<StatusPill tone="success">{t("open")}</StatusPill>}
              value={openRoles}
              muted={openRoles === 0}
              hint={t("acceptingApplicants")}
            />
            <StatTile
              label={<StatusPill tone="warning">{t("closed")}</StatusPill>}
              value={closedRoles}
              muted={closedRoles === 0}
              hint={t("noLongerHiring")}
            />
            <StatTile
              label={<StatusPill tone="accent">{t("applications")}</StatusPill>}
              value={totalApplicants}
              muted={totalApplicants === 0}
              hint={newApplicants > 0 ? t("newThisWeek", { count: newApplicants }) : t("acrossAllRoles")}
            />
          </section>
        </Card>
      ) : null}

      <div
        role="tablist"
        aria-label={t("view")}
        className="flex w-fit flex-wrap items-center gap-1.5"
      >
        <Tab href="/dashboard/jobs" active={!isTrash && !isApproval}>
          {t("allJobs")}
          <span className="tabular-nums opacity-70">{jobs.length}</span>
        </Tab>
        {toApprove.length > 0 || isApproval ? (
          <Tab href="/dashboard/jobs?view=approval" active={isApproval}>
            {t("toApprove")}
            <span className="tabular-nums opacity-70">{toApprove.length}</span>
          </Tab>
        ) : null}
        <Tab href="/dashboard/jobs?view=trash" active={isTrash}>
          <Trash2 className="size-3.5" />
          {t("trash")}
          <span className="tabular-nums opacity-70">{trashed.length}</span>
        </Tab>
      </div>

      {isApproval ? (
        toApprove.length > 0 ? (
          <Card className="gap-0 divide-y divide-hairline overflow-hidden py-0">
            {toApprove.map((job) => (
              <Link
                key={job.id}
                href={`/dashboard/jobs/${job.id}` as Route}
                className="block px-4 py-3.5 transition-colors hover:bg-row-wash focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-near-ink sm:px-5"
              >
                <JobIdentity title={job.title} department={job.department} location={job.location} />
              </Link>
            ))}
          </Card>
        ) : (
          <EmptyState icon={Briefcase} title={t("toApproveEmptyTitle")} description={t("toApproveEmptyDescription")} />
        )
      ) : isTrash ? (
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

function Tab({
  href,
  active,
  children,
}: {
  href: string;
  active: boolean;
  children: React.ReactNode;
}) {
  return (
    <Link
      href={href as Route}
      role="tab"
      aria-selected={active}
      className={cn(
        "flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink",
        active
          ? "bg-near-ink text-pure-snow"
          : "bg-soft-kraft text-soft-ink hover:bg-row-wash hover:text-near-ink",
      )}
    >
      {children}
    </Link>
  );
}
