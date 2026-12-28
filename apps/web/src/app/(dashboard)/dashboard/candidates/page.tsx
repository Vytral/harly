import type { Route } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { ArrowRight, CheckCircle2, ClipboardCheck, Trash2, Upload, Users } from "lucide-react";

import { Button } from "@/components/ui/button";

import { EmptyState } from "@/components/ui/empty-state";
import { Card } from "@/components/ui/card";
import { UserAvatar } from "@/components/ui/UserAvatar";
import { CandidatesTable } from "@/features/candidates/CandidatesTable";
import { toCandidateRows } from "@/features/candidates/directory-rows";
import {
  parseCandidateFilter,
  serializeCandidateFilter,
} from "@/features/filters/candidate-filter";
import { sourceMeta } from "@/features/imports/ui/sources";
import {
  listCandidateDirectoryPage,
  listTrashedCandidates,
} from "@/features/candidates/data";
import { DirectoryTabs, PageTitleRow } from "@/features/candidates/directory-chrome";
import {
  TrashCandidateActions,
  TrashDeletionStatus,
} from "@/features/candidates/TrashCandidateActions";
import { AddCandidateDrawer } from "@/features/candidates/AddCandidateDrawer";
import { listEmailTemplates } from "@/features/email-templates/data";
import { listJobOptions } from "@/features/jobs/data";
import { listWorkspaceMembers } from "@/features/jobs/hiring-team-data";
import { isUnrestrictedScope } from "@/features/search/scope";
import { resolveSearchActor } from "@/features/search/workspace-search";
import { getReviewQueue } from "@/features/review/queue";
import { ReviewQueueList } from "@/features/review/ReviewQueueList";
import { candidateHref, REVIEW_ORIGIN } from "@/features/candidates/origin";
import { SavedViewsMenu } from "@/features/saved-views/SavedViewsMenu";
import { listMySavedViews } from "@/features/saved-views/data";
import { getWorkspaceContext } from "@/features/workspaces/context";
import { can, getRolePolicy, requirePagePermission } from "@/features/workspaces/permissions-server";
import { candidateAvatarFallbackSrcs } from "@/lib/candidate-avatar";
import { getWorkspaceGravatarEnabled } from "@/lib/gravatar";
import { formatRelative } from "@/lib/date";
import type { Metadata } from "next";
import { pageTitle } from "@/lib/page-title";

export const dynamic = "force-dynamic";

type CandidatesPageProps = {
  /**
   * The filter keys (`features/filters`), plus `view`, `import`, `queue` (the
   * viewer's review queue instead of the directory) and `done` (set by
   * auto-advance after the last queue item).
   */
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export function generateMetadata(): Promise<Metadata> {
  return pageTitle("shell.nav.candidates");
}

function ImportLink({ label }: { label: string }) {
  return (
    <Button asChild variant="outline">
      <Link href={"/dashboard/candidates/import" as Route}>
        <Upload aria-hidden className="size-4" />
        {label}
      </Link>
    </Button>
  );
}

export default async function CandidatesPage({ searchParams }: CandidatesPageProps) {
  const t = await getTranslations("candidates.directory");
  const tDuplicates = await getTranslations("candidates.duplicates");
  const locale = await getLocale();
  await requirePagePermission("candidates:view");
  const params = await searchParams;
  const first = (key: string) => [params[key]].flat()[0];
  const view = first("view");
  const importSource = first("import");
  const done = first("done");
  const isQueue = first("queue") === "review";
  const isTrash = !isQueue && view === "trash";
  // Links from before imports had their own page.
  if (importSource) {
    const source = sourceMeta(importSource)?.key;
    redirect(`/dashboard/candidates/import${source ? `?source=${source}` : ""}` as Route);
  }

  const filter = parseCandidateFilter(params);
  const search = serializeCandidateFilter(filter);
  // An empty filtered list still needs its search box and filters; only a
  // directory with nothing in it gets the first-run state.
  const directoryNarrowed = serializeCandidateFilter({ ...filter, sort: undefined }) !== "";
  const workspaceContext = await getWorkspaceContext();
  const policy = await getRolePolicy(workspaceContext.organization.id, workspaceContext.roleKey);
  const [
    directory,
    reviewQueue,
    trashed,
    emailTemplates,
    jobOptions,
    members,
    canCreateCandidates,
    canReject,
    canDelete,
    canExport,
    canEditCandidates,
    canReadTasks,
    canFollowUp,
    savedViews,
    canMove,
    canAskFeedback,
  ] = await Promise.all([
    isQueue
      ? Promise.resolve({ rows: [], moved: [], nextCursor: null, total: { value: 0, capped: false } })
      : listCandidateDirectoryPage({ filter }),
    // The same source Home counts, so "Review queue · N" matches it.
    resolveSearchActor().then((actor) => getReviewQueue(actor)),
    // The trash is not filtered by job scope, so a role limited to specific jobs
    // does not load it (its names and emails cannot be scoped per candidate here).
    isUnrestrictedScope(policy.scope) ? listTrashedCandidates() : Promise.resolve([]),
    listEmailTemplates(),
    listJobOptions(),
    listWorkspaceMembers(),
    can("candidates:edit"),
    can("candidates:reject"),
    can("candidates:delete"),
    can("candidates:export"),
    can("candidates:edit"),
    can("tasks:read"),
    can("tasks:write"),
    listMySavedViews("candidates"),
    can("candidates:move"),
    can("collab:write"),
  ]);
  const gravatarEnabled = await getWorkspaceGravatarEnabled(workspaceContext.organization.id);

  const rows = await toCandidateRows(directory.rows, workspaceContext.organization.id);

  const QUEUE_LIST_LIMIT = 100;
  const queueItems = reviewQueue.items.slice(0, QUEUE_LIST_LIMIT);
  const firstQueueItem = reviewQueue.items[0] ?? null;

  const importJobsProp = jobOptions.map((job) => ({ id: job.id, title: job.title }));

  return (
    <div className="space-y-6">
      <PageTitleRow
        title={isQueue ? t("reviewQueueTitle", { count: reviewQueue.total }) : t("title")}
        description={
          isQueue
            ? t("reviewQueueDescription")
            : undefined
        }
      >
        {isQueue && firstQueueItem ? (
          <Button asChild>
            <Link href={candidateHref(firstQueueItem.candidateId, REVIEW_ORIGIN, firstQueueItem.applicationId) as Route}>
              {t("startReviewing")}
              <ArrowRight className="size-4" />
            </Link>
          </Button>
        ) : null}
        {isQueue || isTrash ? null : <SavedViewsMenu surface="candidates" views={savedViews} canShare={canEditCandidates} />}
        {isQueue || !canEditCandidates ? null : <ImportLink label={t("importCandidates")} />}
        {canCreateCandidates && !isQueue ? (
          <AddCandidateDrawer
            workspaceId={workspaceContext.organization.id}
            jobs={importJobsProp}
            members={members}
            currentUserId={workspaceContext.user.id}
          />
        ) : null}
      </PageTitleRow>

      <DirectoryTabs
        label={t("views")}
        items={[
          { href: "/dashboard/candidates", label: t("all"), count: isQueue
              ? undefined
              : directory.total.capped
                ? `${new Intl.NumberFormat(locale).format(directory.total.value)}+`
                : directory.total.value, active: !isTrash && !isQueue },
          {
            href: "/dashboard/candidates?queue=review",
            label: t("reviewQueue"),
            count: reviewQueue.total,
            icon: <ClipboardCheck className="size-3.5" aria-hidden />,
            active: isQueue,
          },
          {
            href: "/dashboard/candidates?view=trash",
            label: t("trash"),
            count: trashed.length,
            icon: <Trash2 className="size-3.5" aria-hidden />,
            active: isTrash,
          },
          ...(canEditCandidates
            ? [{ href: "/dashboard/candidates/duplicates", label: tDuplicates("tab"), active: false }]
            : []),
        ]}
      />

      {isQueue ? (
        reviewQueue.total === 0 ? (
          <EmptyState
            icon={CheckCircle2}
            title={t("queueCleared")}
            description={t("queueClearedDescription")}
            action={{ href: "/dashboard", label: t("backHome") }}
            secondaryAction={
              <Button asChild variant="outline" size="sm">
                <Link href="/dashboard/candidates">{t("allCandidates")}</Link>
              </Button>
            }
          />
        ) : (
          <div className="space-y-3">
            {done === "1" ? (
              <div
                role="status"
                className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-inner)] bg-sage-wash px-4 py-3 text-[14px] text-near-ink"
              >
                <span>
                  {t("queueDone", { count: reviewQueue.total })}
                </span>
                <Link href="/dashboard" className="font-medium underline-offset-4 hover:underline">
                  {t("backHome")}
                </Link>
              </div>
            ) : null}
            <ReviewQueueList items={queueItems} />
            {reviewQueue.items.length > queueItems.length ? (
              <p className="text-center text-[13px] text-soft-ink">
                {t("queueLimitHint", { shown: queueItems.length, total: reviewQueue.total })}
              </p>
            ) : null}
          </div>
        )
      ) : isTrash ? (
        trashed.length > 0 ? (
          <Card className="gap-0 divide-y divide-hairline overflow-hidden py-0">
            {trashed.map((candidate) => (
              <div key={candidate.id}>
              <div className="flex min-h-[60px] items-center justify-between gap-3 px-5 py-3">
                <span className="flex min-w-0 items-center gap-3">
                  <UserAvatar
                    name={candidate.fullName}
                    src={null}
                    fallbackSrcs={candidateAvatarFallbackSrcs(candidate.email, candidate.githubUrl, { gravatarEnabled })}
                    size="lg"
                  />
                  <span className="min-w-0">
                    <span className="block truncate text-[14.5px] font-medium text-soft-ink">
                      {candidate.fullName}
                    </span>
                    <span className="mt-0.5 block truncate text-[13px] text-soft-ink">
                      {t("deletedAt", { date: formatRelative(candidate.deletedAt, locale) })}
                    </span>
                  </span>
                </span>
                <TrashCandidateActions
                  candidateId={candidate.id}
                  candidateName={candidate.fullName}
                />
              </div>
              {candidate.deletion ? (
                <TrashDeletionStatus candidateId={candidate.id} deletion={candidate.deletion} />
              ) : null}
              </div>
            ))}
          </Card>
        ) : (
          <EmptyState
            icon={Trash2}
            title={t("trashEmpty")}
            description={t("trashEmptyDescription")}
          />
        )
      ) : rows.length === 0 && !directoryNarrowed ? (
        <EmptyState
          icon={Users}
          title={t("emptyTitle")}
          description={t("emptyDescription")}
          action={
            canCreateCandidates ? (
              <AddCandidateDrawer
                workspaceId={workspaceContext.organization.id}
                jobs={importJobsProp}
                members={members}
                currentUserId={workspaceContext.user.id}
              />
            ) : undefined
          }
          secondaryAction={canEditCandidates ? <ImportLink label={t("importCandidates")} /> : undefined}
        />
      ) : (
        <CandidatesTable
          rows={rows}
          nextCursor={directory.nextCursor}
          total={directory.total}
          search={search}
          emailTemplates={emailTemplates}
          access={{ canMove, canReject, canDelete, canExport, canAssignOwner: canEditCandidates, canReadTasks, canFollowUp, canAskFeedback }}
        />
      )}
    </div>
  );
}
