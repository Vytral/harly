"use client";

import { useMemo } from "react";
import {
  CheckCircle2,
  Circle,
  Clock,
  XCircle,
  type LucideIcon,
} from "lucide-react";

import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";

import { cn } from "@/lib/utils";
import {
  taskPriorityTone,
  taskStatusTone,
  TONE_CSS_COLOR,
  TONE_DOT_CLASS,
  TONE_TEXT_CLASS,
} from "@/lib/status-tone";
import { UserAvatar } from "@/components/ui/UserAvatar";
import { PersonLink } from "@/components/people/PersonLink";
import {
  currentTaskDateKey,
  taskDateKey,
  type TaskItem,
  type TaskPriority,
  type TaskStatus,
} from "./shared";

// ── status + priority visual language ────────────────────────────────────────

export const STATUS_ICON: Record<TaskStatus, LucideIcon> = {
  pending: Circle,
  in_progress: Clock,
  completed: CheckCircle2,
  canceled: XCircle,
};

/** Status icon colour, from the shared status tones (DESIGN.md). */
export const STATUS_COLOR: Record<TaskStatus, string> = {
  pending: TONE_TEXT_CLASS[taskStatusTone("pending")],
  in_progress: TONE_TEXT_CLASS[taskStatusTone("in_progress")],
  completed: TONE_TEXT_CLASS[taskStatusTone("completed")],
  canceled: TONE_TEXT_CLASS[taskStatusTone("canceled")],
};

/** Column top-accent colour, for at-a-glance board scanning. */
export const STATUS_ACCENT: Record<TaskStatus, string> = {
  pending: TONE_CSS_COLOR[taskStatusTone("pending")],
  in_progress: TONE_CSS_COLOR[taskStatusTone("in_progress")],
  completed: TONE_CSS_COLOR[taskStatusTone("completed")],
  canceled: TONE_CSS_COLOR[taskStatusTone("canceled")],
};

/** Priority as text + dot in its tone. Due dates carry no colour unless overdue. */
export function priorityStyle(priority: TaskPriority): { dot: string; text: string } {
  const tone = taskPriorityTone(priority);
  return { dot: TONE_DOT_CLASS[tone], text: TONE_TEXT_CLASS[tone] };
}

/** Selected priority option in the create and edit dialogs. */
export function priorityOptionClass(priority: TaskPriority): string {
  return cn("border-current/40", TONE_TEXT_CLASS[taskPriorityTone(priority)]);
}

// ── shared mutation handlers passed down to rows + cards ─────────────────────

export type TaskHandlers = {
  pending: Set<string>;
  cycle: (task: TaskItem) => void;
  setStatus: (id: string, status: TaskStatus) => void;
  remove: (id: string) => void;
  add: (status: TaskStatus) => void;
  edit: (task: TaskItem) => void;
};

// ── due-date urgency ─────────────────────────────────────────────────────────

export type UrgencyKey = "overdue" | "today" | "week" | "later" | "none";

const DAY = 86_400_000;

export function startOfToday(): string {
  return currentTaskDateKey();
}

/** Bucket an open task by how soon it is due , the recruiter's triage order. */
export function urgencyOf(iso: string | null, todayStart: string): UrgencyKey {
  if (!iso) return "none";
  const due = taskDateKey(iso);
  const today = todayStart;
  if (!due) return "none";
  if (due < today) return "overdue";
  if (due === today) return "today";
  const daysAway = Math.round(
    (Date.parse(`${due}T00:00:00`) - Date.parse(`${today}T00:00:00`)) / DAY,
  );
  if (daysAway < 7) return "week";
  return "later";
}

export const URGENCY_ORDER: UrgencyKey[] = ["overdue", "today", "week", "later", "none"];

export const URGENCY_DOT: Record<UrgencyKey, string> = {
  overdue: TONE_DOT_CLASS.danger,
  today: TONE_DOT_CLASS.warning,
  week: TONE_DOT_CLASS.info,
  later: TONE_DOT_CLASS.neutral,
  none: "bg-quiet-mist/60",
};

// ── small shared pieces ──────────────────────────────────────────────────────

export function RelativeDate({
  iso,
  closed = false,
}: {
  iso: string | null;
  /** A completed or canceled task: its date is history, never overdue. */
  closed?: boolean;
}) {
  const t = useTranslations("features.tasks.taskUi");
  const locale = useLocale();
  // Reading the clock is impure, so it lives in useMemo (not the render body).
  const view = useMemo(() => {
    if (!iso) return { label: t("noDate"), cls: "text-faint-ink", dot: "bg-quiet-mist/60" };
    const dateKey = taskDateKey(iso);
    if (!dateKey) return { label: t("noDate"), cls: "text-faint-ink", dot: "bg-quiet-mist/60" };
    const d = new Date(`${dateKey}T12:00:00`);
    const label = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }).format(d);
    if (closed) return { label, cls: "text-soft-ink", dot: "bg-quiet-mist" };
    const today = currentTaskDateKey();
    if (dateKey < today) return { label, cls: TONE_TEXT_CLASS.danger, dot: TONE_DOT_CLASS.danger };
    // The priority carries the colour on a row; a date is only red once it is
    // overdue (DESIGN.md, Status colour). Today reads in ink, not clay.
    if (dateKey === today) return { label, cls: "text-near-ink", dot: "bg-near-ink" };
    return { label, cls: "text-soft-ink", dot: "bg-quiet-mist" };
  }, [closed, iso, locale, t]);

  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-card-inset px-2.5 py-1 text-xs font-medium tabular-nums",
        view.cls,
      )}
    >
      <span aria-hidden className={cn("size-1.5 rounded-full", view.dot)} />
      {view.label}
    </span>
  );
}

/**
 * What a task is about, as one quiet line of links: "Priya Nair · Senior
 * Frontend Engineer · Interview". No per-row icons, and no "Application" chip:
 * every candidate task is about an application, so it carried no information.
 */
export function TaskContextLine({ task, className }: { task: TaskItem; className?: string }) {
  const t = useTranslations("features.tasks.taskRow");
  const parts: React.ReactNode[] = [];
  if (task.candidateName) {
    // The candidate is a person, so they get their face (DESIGN.md, People).
    const avatar = (
      <UserAvatar
        name={task.candidateName}
        src={task.candidateAvatarUrl}
        fallbackSrcs={task.candidateAvatarFallbackSrcs}
        size="sm"
        className="size-4 text-[7px]"
      />
    );
    parts.push(
      task.candidateId ? (
        <Link
          key="candidate"
          href={`/dashboard/candidates/${task.candidateId}`}
          className="inline-flex items-center gap-1.5 hover:text-near-ink hover:underline"
        >
          {avatar}
          {task.candidateName}
        </Link>
      ) : (
        <span key="candidate" className="inline-flex items-center gap-1.5">
          {avatar}
          {task.candidateName}
        </span>
      ),
    );
  }
  if (task.jobTitle) {
    parts.push(
      task.jobId ? (
        <Link key="job" href={`/dashboard/jobs/${task.jobId}`} className="min-w-0 truncate hover:text-near-ink hover:underline">
          {task.jobTitle}
        </Link>
      ) : (
        <span key="job" className="min-w-0 truncate">{task.jobTitle}</span>
      ),
    );
  }
  if (task.interviewId) parts.push(<span key="interview">{t("interview")}</span>);
  if (parts.length === 0) return null;
  return (
    <p className={cn("flex min-w-0 flex-wrap items-center gap-x-1.5 text-caption text-soft-ink", className)}>
      {parts.map((part, index) => (
        <span key={index} className="inline-flex min-w-0 items-center gap-x-1.5">
          {index > 0 ? <span aria-hidden className="text-faint-ink">·</span> : null}
          {part}
        </span>
      ))}
    </p>
  );
}

export function OwnerAvatar({
  name,
  image,
  username,
}: {
  name: string;
  image: string | null;
  username?: string | null;
}) {
  return (
    <PersonLink username={username}>
      <UserAvatar name={name} src={image} size="sm" className="size-6 text-[10px] ring-2 ring-card" />
    </PersonLink>
  );
}
