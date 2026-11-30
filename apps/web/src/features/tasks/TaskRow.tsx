"use client";

import { useTranslations } from "next-intl";

import { cn } from "@/lib/utils";
import type { TaskItem } from "./shared";
import { TaskMenu } from "./TaskCard";
import {
  OwnerAvatar,
  priorityStyle,
  RelativeDate,
  STATUS_COLOR,
  STATUS_ICON,
  TaskContextLine,
  type TaskHandlers,
} from "./task-ui";

export function TaskRow({ task, handlers }: { task: TaskItem; handlers: TaskHandlers }) {
  const t = useTranslations("features.tasks.taskRow");
  const StatusIcon = STATUS_ICON[task.status];
  const prio = priorityStyle(task.priority);
  const done = task.status === "completed";
  const busy = handlers.pending.has(task.id);

  return (
    <div
      className={cn(
        "group flex items-center gap-3 px-4 py-3 transition-colors hover:bg-row-wash",
        busy && "pointer-events-none opacity-50",
      )}
    >
      <button
        type="button"
        onClick={() => handlers.cycle(task)}
        title={t(`statuses.${task.status}`)}
        aria-label={t("statusAction", { status: t(`statuses.${task.status}`) })}
        className={cn(
          "shrink-0 rounded-full transition hover:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink active:scale-95",
          STATUS_COLOR[task.status],
        )}
      >
        <StatusIcon className="size-5" strokeWidth={1.8} />
      </button>

      <div className="min-w-0 flex-1">
        <p className={cn("truncate text-sm font-medium leading-snug text-near-ink", done && "text-faint-ink line-through")}>
          {task.title}
        </p>
        <TaskContextLine task={task} className="mt-1" />
      </div>

      <div className="flex shrink-0 items-center gap-3">
        <span className={cn("hidden items-center gap-1.5 text-xs font-medium sm:inline-flex", prio.text)}>
          <span aria-hidden className={cn("size-1.5 rounded-full", prio.dot)} />
          {t(`priorities.${task.priority}`)}
        </span>
        <span className="hidden sm:inline-flex">
          <RelativeDate
            iso={task.dueDate}
            closed={task.status === "completed" || task.status === "canceled"}
          />
        </span>
        <OwnerAvatar name={task.ownerName} image={task.ownerImage} username={task.ownerUsername} />
        <TaskMenu task={task} handlers={handlers} />
      </div>
    </div>
  );
}
