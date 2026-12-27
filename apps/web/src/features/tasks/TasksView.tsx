"use client";

import { useConfirm } from "@/components/ui/confirm-dialog";
import { useCallback, useEffect, useEffectEvent, useMemo, useState, useTransition } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { KanbanSquare, List, Plus } from "lucide-react";
import { toast } from "@/lib/notification-island/toast";

import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Filters, type FilterDef } from "@/components/ui/filters";
import { useUrlFilters } from "@/components/ui/use-url-filters";
import { PageTitle } from "@/components/dashboard/PageTitleContext";
import { deleteTask, updateTask } from "./actions";
import { CreateTaskDialog } from "./CreateTaskDialog";
import { EditTaskDialog } from "./EditTaskDialog";
import { TaskBoard } from "./TaskBoard";
import { TaskList } from "./TaskList";
import { type TaskHandlers } from "./task-ui";
import { TASK_PRIORITIES, TASK_STATUSES, type TaskItem, type TaskStatus } from "./shared";
import { loadTaskGroupAction } from "./paged-actions";
import type { TaskGroup, TaskLayout, TaskSummary } from "./paged-shared";
import {
  parseTaskFilters,
  serializeTaskFilters,
  TASK_DUE_VALUES,
  TASK_KINDS,
  TASK_VIEW_KEYS,
} from "./url-filters";
import { SavedViewsMenu } from "@/features/saved-views/SavedViewsMenu";
import type { SavedViewItem } from "@/features/saved-views/shared";
import type { TaskContextOptions } from "./TaskLinkFields";
import { useOpenFromQuery } from "@/components/dashboard/use-open-from-query";

type Member = { id: string; name: string; image: string | null };
type Key = (typeof TASK_VIEW_KEYS)[number];
const LAYOUT_KEY = ["view"] as const;

const NEXT_STATUS: Record<TaskStatus, TaskStatus> = {
  pending: "in_progress",
  in_progress: "completed",
  completed: "pending",
  canceled: "pending",
};

function SummaryChip({ count, label, tone }: { count: number; label: string; tone: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-pure-snow px-2.5 py-1 text-xs font-medium shadow-[var(--shadow-card)]">
      <span className={cn("size-1.5 rounded-full", tone)} />
      <span className="tabular-nums">{count}</span>
      <span className="text-soft-ink">{label}</span>
    </span>
  );
}

type Extra = { items: TaskItem[]; nextCursor: string | null };

/**
 * The server sends the first rows of each group; "load more" appends to one. A
 * refresh after an action reads the extended groups again at the same length.
 */
function useTaskGroups(groups: TaskGroup[], search: string, layout: TaskLayout, today: string) {
  const [state, setState] = useState(() => ({
    source: groups,
    key: `${layout}?${search}`,
    extra: {} as Record<string, Extra>,
  }));
  const key = `${layout}?${search}`;
  if (state.source !== groups) {
    setState({ source: groups, key, extra: state.key === key ? state.extra : {} });
  }
  const [loading, startLoading] = useTransition();
  const t = useTranslations("features.tasks.tasksView");

  function load(group: string, cursor: string | undefined, limit?: number) {
    startLoading(async () => {
      try {
        const page = await loadTaskGroupAction({ search, layout, today, group, cursor, limit });
        setState((current) => {
          if (current.key !== key) return current;
          const before = cursor
            ? (current.extra[group] ?? current.source.find((item) => item.key === group))?.items ?? []
            : [];
          const seen = new Set(before.map((item) => item.id));
          const items = [...before, ...page.items.filter((item) => !seen.has(item.id))];
          return { ...current, extra: { ...current.extra, [group]: { items, nextCursor: page.nextCursor } } };
        });
      } catch {
        toast.error(t("loadFailed"));
      }
    });
  }

  const reread = useEffectEvent(() => {
    for (const [group, extra] of Object.entries(state.extra)) {
      load(group, undefined, Math.min(Math.max(extra.items.length, 1), 500));
    }
  });
  useEffect(() => reread(), [state.source]);

  const merged = groups.map((group) => ({ ...group, ...state.extra[group.key] }));
  return {
    groups: merged,
    loading,
    hasMore: (group: string) => Boolean(merged.find((item) => item.key === group)?.nextCursor),
    loadMore: (group: string) => {
      const cursor = merged.find((item) => item.key === group)?.nextCursor;
      if (cursor) load(group, cursor);
    },
  };
}

export function TasksView({
  groups,
  summary,
  today,
  layout,
  openTask = null,
  members,
  contextOptions,
  currentUserId,
  savedViews,
  canShare,
}: {
  groups: TaskGroup[];
  summary: TaskSummary;
  /** The day the groups and "overdue" were computed for. */
  today: string;
  layout: TaskLayout;
  /** The task `?task=<id>` asks for, which may not be among the loaded rows. */
  openTask?: TaskItem | null;
  members: Member[];
  currentUserId: string;
  contextOptions: TaskContextOptions;
  savedViews: SavedViewItem[];
  canShare: boolean;
}) {
  const t = useTranslations("features.tasks.tasksView");
  // Optimistic edits are derived on top of the server's rows , a
  // status-override map plus a removed-set , so there is no prop→state mirror
  // (no setState-in-effect). After revalidation the server truth flows in and
  // each override becomes a no-op once it matches.
  const [statusOverride, setStatusOverride] = useState<Record<string, TaskStatus>>({});
  const [removed, setRemoved] = useState<Set<string>>(() => new Set());
  const [pending, setPending] = useState<Set<string>>(() => new Set());
  // `?new=1` (header "+" menu) opens the create sheet on arrival.
  const [createOpen, setCreateOpen] = useOpenFromQuery("new");
  const [createStatus, setCreateStatus] = useState<TaskStatus>("pending");
  const searchParams = useSearchParams();
  // `?task=<id>` (Home's task rows) opens that task for editing on arrival.
  const taskParam = searchParams.get("task");
  const [editingTask, setEditingTask] = useState<TaskItem | null>(openTask);
  const [seenTaskParam, setSeenTaskParam] = useState(taskParam);
  // Waits for the server's copy of the task the new address asks for.
  if (taskParam !== seenTaskParam && (taskParam === null || openTask?.id === taskParam)) {
    setSeenTaskParam(taskParam);
    if (taskParam) setEditingTask(openTask);
  }
  const router = useRouter();

  // Filters live in the URL and the server applies them, so a link lands on a
  // filtered list and a reload keeps it.
  const url = useUrlFilters<Key>(TASK_VIEW_KEYS, { preserve: LAYOUT_KEY });
  const filter = useMemo(
    () => parseTaskFilters(new URLSearchParams(searchParams.toString())),
    [searchParams],
  );
  const search = serializeTaskFilters(filter);
  const list = useTaskGroups(groups, search, layout, today);

  useEffect(() => {
    if (!taskParam) return;
    const next = new URLSearchParams(window.location.search);
    next.delete("task");
    const qs = next.toString();
    window.history.replaceState(null, "", qs ? `?${qs}` : window.location.pathname);
  }, [taskParam]);
  const confirm = useConfirm();

  const tasks = useMemo(
    () =>
      list.groups
        .flatMap((group) => group.items)
        .filter((t) => !removed.has(t.id))
        .map((t) => {
          const ov = statusOverride[t.id];
          return ov && ov !== t.status ? { ...t, status: ov } : t;
        }),
    [list.groups, statusOverride, removed],
  );
  const totals = Object.fromEntries(list.groups.map((group) => [group.key, group.total]));

  const settle = useCallback((id: string) => {
    setPending((p) => {
      const next = new Set(p);
      next.delete(id);
      return next;
    });
  }, []);

  const runStatus = useCallback(
    async (id: string, status: TaskStatus) => {
      setPending((p) => new Set(p).add(id));
      setStatusOverride((o) => ({ ...o, [id]: status }));
      const res = await updateTask({ taskId: id, status });
      settle(id);
      // Drop the override either way: on success the server (via revalidate) is
      // now authoritative, so keeping it would mask later concurrent updates.
      setStatusOverride((o) => {
        if (!(id in o)) return o;
        const next = { ...o };
        delete next[id];
        return next;
      });
      if (!res.success) {
        toast.error(res.error ?? t("updateFailed"));
      } else {
        router.refresh();
      }
    },
    [router, settle, t],
  );

  const runRemove = useCallback(
    async (id: string) => {
      if (
        !(await confirm({
          tone: "warning",
          title: t("archiveTitle"),
          description: t("archiveDescription"),
          confirmLabel: t("archiveConfirm"),
        }))
      )
        return;
      setPending((p) => new Set(p).add(id));
      setRemoved((r) => new Set(r).add(id));
      const res = await deleteTask(id);
      settle(id);
      if (!res.success) {
        setRemoved((r) => {
          const next = new Set(r);
          next.delete(id);
          return next;
        });
        toast.error(res.error ?? t("deleteFailed"));
      } else {
        router.refresh();
      }
    },
    [confirm, router, settle, t],
  );

  const handlers = useMemo<TaskHandlers>(
    () => ({
      pending,
      cycle: (task) => runStatus(task.id, NEXT_STATUS[task.status]),
      setStatus: (id, status) => runStatus(id, status),
      remove: (id) => runRemove(id),
      add: (status) => {
        setCreateStatus(status);
        setCreateOpen(true);
      },
      edit: (task) => setEditingTask(task),
    }),
    [pending, runStatus, runRemove, setCreateOpen],
  );

  const owner = (value: string) => (value === currentUserId ? "me" : value);
  const ownerOptions = [
    { value: "me", label: t("me") },
    ...members.filter((m) => m.id !== currentUserId).map((m) => ({ value: m.id, label: m.name })),
  ];
  for (const value of filter.owner.map(owner)) {
    if (!ownerOptions.some((option) => option.value === value)) {
      ownerOptions.push({ value, label: t("unavailableMember") });
    }
  }
  const select = (key: Key, label: string, options: { value: string; label: string }[], optional = false) =>
    ({ key, label, kind: "select", multiple: true, options, optional }) satisfies FilterDef<Key>;
  const filterDefs: FilterDef<Key>[] = [
    select("owner", t("assignee"), ownerOptions),
    select("priority", t("priority"), TASK_PRIORITIES.map((value) => ({ value, label: t(`priorities.${value}`) }))),
    select("status", t("status"), TASK_STATUSES.map((value) => ({ value, label: t(`statuses.${value}`) }))),
    select(
      "due",
      t("due"),
      TASK_DUE_VALUES.map((value) => ({ value, label: t(`dueValues.${value}`) })),
    ),
    select("kind", t("kind"), TASK_KINDS.map((value) => ({ value, label: t(`kinds.${value}`) }))),
  ];
  const filtersActive = search !== "";

  return (
    <div className="space-y-5">
      <PageTitle title={t("pageTitle")} />

      <div className="flex flex-wrap items-center justify-end gap-2">
        <SavedViewsMenu surface="tasks" views={savedViews} canShare={canShare} />
        <div className="flex flex-wrap items-center gap-1.5 sm:ml-auto">
          <SummaryChip count={summary.open} label={t("summaryOpen")} tone="bg-slate-info" />
          <SummaryChip count={summary.overdue} label={t("summaryOverdue")} tone="bg-rust" />
          <SummaryChip count={summary.done} label={t("summaryDone")} tone="bg-success-olive" />
        </div>

        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-full bg-soft-kraft p-0.5">
            {([
              { key: "list", icon: List, label: t("listView") },
              { key: "board", icon: KanbanSquare, label: t("boardView") },
            ] as const).map(({ key, icon: Icon, label }) => (
              <button
                key={key}
                type="button"
                onClick={() => url.set("view", key === "board" ? ["board"] : null)}
                aria-label={label}
                aria-pressed={layout === key}
                className={cn(
                  "rounded-full p-1.5 transition",
                  layout === key ? "bg-pure-snow text-near-ink" : "text-soft-ink hover:text-near-ink",
                )}
              >
                <Icon className="size-4" />
              </button>
            ))}
          </div>
          <Button
            onClick={() => {
              setCreateStatus("pending");
              setCreateOpen(true);
            }}
          >
            <Plus className="size-4" />
            {t("newTask")}
          </Button>
        </div>
      </div>

      <Filters
        search={{ key: "q", label: t("searchLabel"), placeholder: t("searchPlaceholder") }}
        filters={filterDefs}
        values={{ ...filter, q: filter.q ? [filter.q] : [], owner: filter.owner.map(owner) }}
        onChange={(key, value) => url.set(key, value)}
        onClear={url.clear}
      />

      {layout === "list" ? (
        <TaskList
          tasks={tasks}
          handlers={handlers}
          filtersActive={filtersActive}
          totals={totals}
          today={today}
          hasMore={list.hasMore}
          loading={list.loading}
          onLoadMore={list.loadMore}
        />
      ) : (
        <TaskBoard
          tasks={tasks}
          handlers={handlers}
          totals={totals}
          hasMore={list.hasMore}
          loading={list.loading}
          onLoadMore={list.loadMore}
        />
      )}

      <CreateTaskDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        members={members}
        defaultStatus={createStatus}
        contextOptions={contextOptions}
      />

      <EditTaskDialog
        open={editingTask !== null}
        onOpenChange={(v) => { if (!v) setEditingTask(null); }}
        task={editingTask}
        members={members}
        contextOptions={contextOptions}
        onSave={() => {
          setEditingTask(null);
          router.refresh();
        }}
      />
    </div>
  );
}
