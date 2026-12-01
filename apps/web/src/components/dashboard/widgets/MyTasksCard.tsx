"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { Route } from "next";
import { SquareCheck } from "lucide-react";

import { Checkbox } from "@/components/ui/checkbox";
import { StatusPill } from "@/components/ui/status-pill";
import { UserAvatar } from "@/components/ui/UserAvatar";
import { updateTask } from "@/features/tasks/actions";
import { toast } from "@/lib/notification-island/toast";
import { taskPriorityTone, TONE_TEXT_CLASS } from "@/lib/status-tone";
import type { MyDashboardTask } from "@/features/dashboard/widgets";
import { Tile, TileLink, TileMoreLink } from "./primitives";
import { CardHeader } from "@/components/ui/card";

// The priority chip carries the colour on a row; the due date turns red only
// when it is overdue (DESIGN.md, Status colour).
const dueStateClass: Record<string, string> = {
  overdue: TONE_TEXT_CLASS.danger,
  today: "text-near-ink",
  soon: "text-soft-ink",
};

const OPEN_TASKS_HREF = "/dashboard/tasks?owner=me&status=pending,in_progress" as Route;

/**
 * My open tasks. The checkbox completes a task in place (optimistic; the row
 * comes back with an error toast if the server refuses) and the row opens the
 * task on the Tasks page. Home folds the card into one line when nothing is open.
 */
export function MyTasksCard({
  tasks,
  className,
}: {
  tasks: { total: number; items: MyDashboardTask[] };
  className?: string;
}) {
  const t = useTranslations("shell.myTasks");
  const locale = useLocale();
  const router = useRouter();
  const [completed, setCompleted] = useState<ReadonlySet<string>>(() => new Set());

  async function complete(id: string) {
    setCompleted((prev) => new Set(prev).add(id));
    const res = await updateTask({ taskId: id, status: "completed" });
    if (!res.success) {
      setCompleted((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
      toast.error(res.error ?? t("completeError"));
      return;
    }
    router.refresh();
  }

  const items = tasks.items.filter((task) => !completed.has(task.id));
  const total = tasks.total - (tasks.items.length - items.length);

  return (
    <Tile className={className}>
      <CardHeader className="pt-5"
        icon={SquareCheck}
        title={t("title")}
        count={total}
        action={<TileLink href={OPEN_TASKS_HREF}>{t("viewAll")}</TileLink>}
      />
      <div className="flex flex-1 flex-col px-2 pb-3 pt-3">
        <ul className="flex flex-1 flex-col gap-0.5">
            {items.map((task) => {
              const due = !task.dueDate ? null : task.dueState === "overdue" ? t("overdue") : task.dueState === "today" ? t("dueToday") : t("dueDate", { date: new Date(task.dueDate).toLocaleDateString(locale, { month: "short", day: "numeric" }) });
              return (
                <li
                  key={task.id}
                  className="flex items-center gap-3 rounded-[var(--radius-md)] pl-3 pr-3 transition-colors hover:bg-row-wash"
                >
                  <Checkbox
                    aria-label={t("markDone", { title: task.title })}
                    checked={false}
                    onCheckedChange={() => void complete(task.id)}
                  />
                  <Link
                    href={`/dashboard/tasks?task=${task.id}` as Route}
                    className="group flex min-w-0 flex-1 items-center gap-3 rounded-[var(--radius-md)] py-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
                  >
                    {task.candidate ? (
                      <UserAvatar
                        name={task.candidate.name}
                        src={task.candidate.avatarUrl}
                        fallbackSrcs={task.candidate.avatarFallbackSrcs}
                        size="sm"
                      />
                    ) : null}
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-body font-medium text-near-ink">{task.title}</p>
                      <div className="flex items-center gap-2">
                        {task.context && (
                          <p className="truncate text-caption text-soft-ink">{task.context}</p>
                        )}
                        {due && (
                          <p className={`shrink-0 text-caption font-medium ${dueStateClass[task.dueState ?? "soon"]}`}>
                            {due}
                          </p>
                        )}
                      </div>
                    </div>
                    <StatusPill tone={taskPriorityTone(task.priority)} className="shrink-0">
                      {t(task.priority)}
                    </StatusPill>
                  </Link>
                </li>
              );
            })}
          </ul>
        {items.length === 0 ? <p className="px-3 py-2 text-small text-soft-ink">{t("noOpenTasks")}</p> : null}
        {total > items.length ? (
          <TileMoreLink href={OPEN_TASKS_HREF}>{t("more", { count: total - items.length })}</TileMoreLink>
        ) : null}
      </div>
    </Tile>
  );
}
