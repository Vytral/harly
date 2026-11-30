import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * Shared building blocks for the settings surface so every section reads the
 * same: a duotone feature tile + title + description header, status pills, and
 * a divided "cockpit" stat strip. Keeps each section card consistent without a
 * per-file re-implementation.
 */

type IconType = React.ComponentType<{ className?: string }>;

export function SectionHeader({
  icon: Icon,
  title,
  description,
  badge,
  action,
  className,
}: {
  icon: IconType;
  title: ReactNode;
  description: ReactNode;
  badge?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between",
        className,
      )}
    >
      <div className="flex items-start gap-4">
        <span className="grid size-10 shrink-0 place-items-center rounded-[var(--radius-btn)] border border-hairline bg-pure-snow text-near-ink">
          <Icon className="size-5" />
        </span>
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-title font-semibold text-near-ink">
              {title}
            </h2>
            {badge}
          </div>
          <p className="max-w-prose text-sm text-muted-foreground">
            {description}
          </p>
        </div>
      </div>
      {action ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2">{action}</div>
      ) : null}
    </div>
  );
}

/**
 * One cell of a divided key/value strip (account, calendar, status…). Text
 * values, not KPIs: numbers that matter use `StatTile`.
 */
export function StatCell({
  label,
  children,
  className,
}: {
  label: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("px-5 py-4", className)}>
      <p className="text-caption font-medium text-soft-ink">{label}</p>
      <div className="mt-1 flex min-h-6 items-center gap-2 text-body font-medium text-near-ink">
        {children}
      </div>
    </div>
  );
}

