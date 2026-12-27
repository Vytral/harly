import type { Metadata } from "next";
import { redirect } from "next/navigation";
import type { Route } from "next";

import { listFeedback, listFeedbackFilterOptions, listOwedApplicationIds } from "@/features/feedback/data";
import { FeedbackView } from "@/features/feedback/FeedbackView";
import {
  FEEDBACK_PAGE_PERMISSIONS,
  feedbackViews,
  MAX_SHARED_REVIEW,
  parseFeedbackFilter,
} from "@/features/feedback/shared";
import { TaskSectionTabs } from "@/features/feedback/TaskSectionTabs";
import { resolveSearchActor } from "@/features/search/workspace-search";
import { can, requireAnyPagePermission } from "@/features/workspaces/permissions-server";
import { pageTitle } from "@/lib/page-title";

export const dynamic = "force-dynamic";

export function generateMetadata(): Promise<Metadata> {
  return pageTitle("features.feedback.title");
}

export default async function FeedbackPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireAnyPagePermission(FEEDBACK_PAGE_PERMISSIONS);
  const actor = await resolveSearchActor();
  const views = feedbackViews(actor.permissions);
  if (views.length === 0) redirect("/dashboard" as Route);
  const filter = parseFeedbackFilter(await searchParams, views);
  const [page, options, owedIds, showTasks] = await Promise.all([
    listFeedback(actor, filter),
    listFeedbackFilterOptions(actor, filter.view),
    filter.view === "owed" ? listOwedApplicationIds(actor, MAX_SHARED_REVIEW) : [],
    can("tasks:read"),
  ]);

  return (
    <div className="space-y-5">
      {showTasks ? <TaskSectionTabs current="feedback" /> : null}
      <FeedbackView
        key={JSON.stringify(filter)}
        views={views}
        filter={filter}
        page={page}
        jobs={options.jobs}
        reviewers={options.reviewers}
        owedIds={owedIds}
        userId={actor.userId}
      />
    </div>
  );
}
