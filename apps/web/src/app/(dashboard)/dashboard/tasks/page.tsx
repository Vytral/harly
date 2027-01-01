import { feedbackViews } from "@/features/feedback/shared";
import { TaskSectionTabs } from "@/features/feedback/TaskSectionTabs";
import { listMySavedViews } from "@/features/saved-views/data";
import { getTask, listTaskContextOptions, listWorkspaceMembers } from "@/features/tasks/data";
import { getTaskSummary, listTaskGroups } from "@/features/tasks/paged";
import { localDateKey } from "@/features/reports/window";
import { personTimeZone } from "@/features/work/time-zone";
import { TasksView } from "@/features/tasks/TasksView";
import { parseTaskFilters } from "@/features/tasks/url-filters";
import { getWorkspaceContext } from "@/features/workspaces/context";
import { resolveSearchActor } from "@/features/search/workspace-search";
import { can, requirePagePermission } from "@/features/workspaces/permissions-server";
import type { Metadata } from "next";
import { pageTitle } from "@/lib/page-title";

export const dynamic = "force-dynamic";

type TasksPageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export function generateMetadata(): Promise<Metadata> {
  return pageTitle("shell.nav.tasks");
}

export default async function TasksPage({ searchParams }: TasksPageProps) {
  await requirePagePermission("tasks:read");
  const params = await searchParams;
  const one = (key: string) => [params[key]].flat()[0];
  const layout = one("view") === "board" ? "board" : "list";
  const taskId = one("task");
  const { user, organization } = await getWorkspaceContext();
  // "Today" is the viewer's, as on Home.
  const today = localDateKey(new Date(), await personTimeZone(organization.id, user.id));
  const [groups, summary, members, contextOptions, openTask, savedViews, canShare] = await Promise.all([
    listTaskGroups(parseTaskFilters(params), { layout, today }),
    getTaskSummary(today),
    listWorkspaceMembers(),
    listTaskContextOptions(),
    taskId && /^[0-9a-f-]{36}$/i.test(taskId) ? getTask(taskId) : null,
    listMySavedViews("tasks"),
    can("candidates:edit"),
  ]);

  const feedback = feedbackViews((await resolveSearchActor()).permissions).length > 0;

  return (
    <div className="space-y-5">
      {feedback ? <TaskSectionTabs current="tasks" /> : null}
      <TasksView
      groups={groups}
      summary={summary}
      today={today}
      layout={layout}
      openTask={openTask}
      members={members}
      contextOptions={contextOptions}
      currentUserId={user.id}
      savedViews={savedViews}
      canShare={canShare}
    />
    </div>
  );
}
