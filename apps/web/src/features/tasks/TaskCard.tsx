"use client";

import { useDraggable } from "@dnd-kit/core";
import { CSS } from "@dnd-kit/utilities";
import {
  Briefcase,
  CalendarClock,
  CheckCircle2,
  Circle,
  Clock,
  GripVertical,
  FileText,
  MoreHorizontal,
  Pencil,
  Trash2,
  User,
} from "lucide-react";

import Link from "next/link";
import { useTranslations } from "next-intl";

import { cn } from "@/lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { TaskItem } from "./shared";
import {
  OwnerAvatar,
  PRIORITY,
  RelativeDate,
  STATUS_COLOR,
  STATUS_ICON,
  type TaskHandlers,
} from "./task-ui";

export function TaskMenu({ task, handlers }: { task: TaskItem; handlers: TaskHandlers }) {
  const t = useTranslations("features.tasks.taskCard");
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={t("actionsLabel")}
          onPointerDown={(e) => e.stopPropagation()}
          className="rounded-md p-1 text-muted-foreground max-md:opacity-100 opacity-0 transition hover:bg-muted hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
        >
          <MoreHorizontal className="size-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">
        <DropdownMenuItem onClick={() => handlers.edit(task)}>
          <Pencil className="mr-2 size-4" /> {t("edit")}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => handlers.setStatus(task.id, "pending")}>
          <Circle className="mr-2 size-4 text-muted-foreground" /> {t("statuses.pending")}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => handlers.setStatus(task.id, "in_progress")}>
          <Clock className="mr-2 size-4 text-clay" /> {t("statuses.in_progress")}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => handlers.setStatus(task.id, "completed")}>
          <CheckCircle2 className="mr-2 size-4 text-primary" /> {t("statuses.completed")}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => handlers.remove(task.id)} className="text-destructive">
          <Trash2 className="mr-2 size-4" /> {t("delete")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Meta({ task }: { task: TaskItem }) {
  const t = useTranslations("features.tasks.taskCard");
  if (!task.candidateName && !task.jobTitle && !task.applicationId && !task.interviewId) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
      {task.candidateName && (
        <span className="inline-flex items-center gap-1">
          <User className="size-3" />
          {task.candidateId ? (
            <Link href={`/dashboard/candidates/${task.candidateId}`} className="hover:underline">
              {task.candidateName}
            </Link>
          ) : (
            task.candidateName
          )}
        </span>
      )}
      {task.jobTitle && (
        <span className="inline-flex min-w-0 items-center gap-1">
          <Briefcase className="size-3 shrink-0" />
          {task.jobId ? (
            <Link href={`/dashboard/jobs/${task.jobId}`} className="truncate hover:underline">
              {task.jobTitle}
            </Link>
          ) : (
            <span className="truncate">{task.jobTitle}</span>
          )}
        </span>
      )}
      {task.applicationId && (
        <span className="inline-flex items-center gap-1">
          <FileText className="size-3" />
          {task.candidateId ? (
            <Link href={`/dashboard/candidates/${task.candidateId}`} className="hover:underline">
              {t("application")}
            </Link>
          ) : (
            t("application")
          )}
        </span>
      )}
      {task.interviewId && (
        <span className="inline-flex items-center gap-1">
          <CalendarClock className="size-3" />
          {task.candidateId ? (
            <Link href={`/dashboard/candidates/${task.candidateId}`} className="hover:underline">
              {t("interview")}
            </Link>
          ) : (
            t("interview")
          )}
        </span>
      )}
    </div>
  );
}

/** Presentational card , used by the draggable card and the drag overlay. */
export function TaskCardView({
  task,
  handlers,
  dragging,
  withHandle,
}: {
  task: TaskItem;
  handlers?: TaskHandlers;
  dragging?: boolean;
  withHandle?: boolean;
}) {
  const t = useTranslations("features.tasks.taskCard");
  const StatusIcon = STATUS_ICON[task.status];
  const prio = PRIORITY[task.priority];
  const done = task.status === "completed";

  return (
    <div
      className={cn(
        "group rounded-[var(--radius-inner)] bg-pure-snow p-3.5 transition",
        dragging ? "shadow-[var(--shadow-float)] ring-2 ring-near-ink/20" : "shadow-[var(--shadow-card)] hover:bg-row-wash",
      )}
    >
      <div className="flex items-start gap-2.5">
        {handlers ? (
          <button
            type="button"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => handlers.cycle(task)}
            title={t(`statuses.${task.status}`)}
            aria-label={t("statusAction", { status: t(`statuses.${task.status}`) })}
            className={cn("mt-0.5 shrink-0 rounded-full transition hover:scale-110 active:scale-95", STATUS_COLOR[task.status])}
          >
            <StatusIcon className="size-[18px]" strokeWidth={2} />
          </button>
        ) : (
          <StatusIcon className={cn("mt-0.5 size-[18px] shrink-0", STATUS_COLOR[task.status])} strokeWidth={2} />
        )}

        <p className={cn("min-w-0 flex-1 text-sm font-medium leading-snug", done && "text-muted-foreground line-through")}>
          {task.title}
        </p>

        {withHandle && (
          <GripVertical className="mt-0.5 size-4 shrink-0 text-muted-foreground/40 max-md:opacity-100 opacity-0 transition group-hover:opacity-100" />
        )}
        {handlers && <TaskMenu task={task} handlers={handlers} />}
      </div>

      <div className="mt-2.5 space-y-2 pl-[28px]">
        <Meta task={task} />
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-xs">
            <span aria-hidden className={cn("size-1.5 rounded-full", prio.dot)} />
            <RelativeDate
            iso={task.dueDate}
            closed={task.status === "completed" || task.status === "canceled"}
          />
          </span>
          <OwnerAvatar name={task.ownerName} image={task.ownerImage} username={task.ownerUsername} />
        </div>
      </div>
    </div>
  );
}

export function TaskCard({ task, handlers }: { task: TaskItem; handlers: TaskHandlers }) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: task.id,
    data: { status: task.status },
  });
  const busy = handlers.pending.has(task.id);

  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), opacity: isDragging ? 0.4 : busy ? 0.5 : 1 }}
      className={cn("touch-none cursor-grab active:cursor-grabbing", busy && "pointer-events-none")}
      {...attributes}
      {...listeners}
    >
      <TaskCardView task={task} handlers={handlers} withHandle />
    </div>
  );
}

export function TaskCardOverlay({ task }: { task: TaskItem }) {
  return (
    <div className="w-72 rotate-1 cursor-grabbing">
      <TaskCardView task={task} dragging />
    </div>
  );
}
