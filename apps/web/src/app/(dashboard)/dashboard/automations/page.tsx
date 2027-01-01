import { eq } from "drizzle-orm";

import { isDemoMode } from "@harly/config";
import { db, user } from "@harly/db";
import { AutomationsManager } from "@/features/automations/AutomationsManager";
import { AutomationsDemo } from "@/features/automations/AutomationsDemo";
import {
  countAttention,
  listAttention,
  listRuns,
  listWorkflowStats,
} from "@/features/automations/activity/data";
import {
  AUTOMATION_TABS,
  RUN_STATE_FILTERS,
  type RunStateFilter,
} from "@/features/automations/activity/types";
import { AutomationsTabs } from "@/features/automations/activity/ui/AutomationsTabs";
import { RunList } from "@/features/automations/activity/ui/RunList";
import {
  listPendingWorkflowApprovals,
  listWorkflows,
  getWorkspaceAutomationPolicy,
  serializeWorkflow,
} from "@/features/automations/data";
import { activeMemberNames, runAsProblems } from "@/features/automations/run-as";
import { resolveSearchActor } from "@/features/search/workspace-search";
import { requirePagePermission } from "@/features/workspaces/permissions-server";
import { WorkspaceAutomationControls } from "@/features/automations/WorkspaceAutomationControls";
import type { Metadata } from "next";
import { pageTitle } from "@/lib/page-title";

export const dynamic = "force-dynamic";

export function generateMetadata(): Promise<Metadata> {
  return pageTitle("shell.nav.automations");
}

export default async function AutomationsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (isDemoMode()) {
    return <AutomationsDemo />;
  }

  const workspace = await requirePagePermission("automations:manage");
  const params = await searchParams;
  const one = (key: string) => {
    const value = params[key];
    return (Array.isArray(value) ? value[0] : value) || undefined;
  };
  const tab = AUTOMATION_TABS.find((value) => value === one("tab")) ?? "automations";
  const actor = await resolveSearchActor();
  const [attention, stats] = await Promise.all([countAttention(actor), listWorkflowStats(actor)]);
  const workflowFilter = stats.map(({ id, name }) => ({ id, name }));

  if (tab !== "automations") {
    const state = one("state");
    const initial =
      tab === "attention"
        ? await listAttention(actor, { workflowId: one("workflow") })
        : await listRuns(actor, {
            workflowId: one("workflow"),
            state: RUN_STATE_FILTERS.includes(state as RunStateFilter) ? (state as RunStateFilter) : undefined,
            from: one("from"),
            to: one("to"),
            candidateId: one("person"),
          });
    return (
      <AutomationsTabs tab={tab} attention={attention}>
        <RunList key={tab} view={tab} initial={initial} workflows={workflowFilter} />
      </AutomationsTabs>
    );
  }

  const workflows = await listWorkflows(workspace.organization.id);
  const policy = await getWorkspaceAutomationPolicy(workspace.organization.id);
  const approvals = await listPendingWorkflowApprovals({ actor });
  const [members, problems] = await Promise.all([
    activeMemberNames(workspace.organization.id),
    runAsProblems(workspace.organization.id, workflows),
  ]);

  const [pausedBy] =
    !policy.enabled && policy.pausedById
      ? await db.select({ name: user.name }).from(user).where(eq(user.id, policy.pausedById)).limit(1)
      : [];

  return (
    <AutomationsTabs tab={tab} attention={attention}>
      {/* The workspace switch only matters once there is something to pause,
          or while everything is paused. */}
      {workflows.length > 0 || !policy.enabled ? (
        <WorkspaceAutomationControls initialPolicy={policy} pausedByName={pausedBy?.name ?? null} />
      ) : null}
      <AutomationsManager
        initialWorkflows={workflows.map(serializeWorkflow)}
        initialApprovals={approvals}
        stats={stats}
        members={members}
        runAsProblems={Object.fromEntries(problems)}
      />
    </AutomationsTabs>
  );
}
