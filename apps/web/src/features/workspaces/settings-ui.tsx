import type { ComponentType, ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * Shared building blocks for the settings surface so every section reads the
 * same: an icon tile + title + description header and a divided key/value
 * strip. Keeps each section card consistent without a per-file
 * re-implementation.
 */

type IconType = ComponentType<{ className?: string }>;

/**
 * The soft rounded tile that carries a section's icon: one icon per card or
 * section, never per row. `tone="sage"` is the warmer variant used on cards
 * that represent a thing (a role, a policy) rather than a settings section.
 */
export function IconTile({
  icon: Icon,
  size = "md",
  tone = "snow",
  className,
}: {
  icon: IconType;
  size?: "sm" | "md" | "lg";
  tone?: "snow" | "sage";
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "grid shrink-0 place-items-center",
        size === "lg"
          ? "size-11 rounded-2xl"
          : size === "sm"
            ? "size-8 rounded-[var(--radius-btn)]"
            : "size-10 rounded-[var(--radius-btn)]",
        tone === "sage"
          ? "bg-sage-wash text-sage-ink ring-1 ring-sage-ink/10"
          : "border border-hairline bg-pure-snow text-near-ink shadow-[0_1px_2px_rgba(23,23,23,0.04)]",
        className,
      )}
    >
      <Icon
        className={size === "lg" ? "size-6" : size === "sm" ? "size-4" : "size-5"}
      />
    </span>
  );
}

export function SectionHeader({
  icon,
  title,
  description,
  badge,
  action,
  className,
}: {
  /** The section's icon, drawn in an {@link IconTile}. */
  icon?: IconType;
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
      <div className="flex min-w-0 items-start gap-4">
        {icon ? <IconTile icon={icon} /> : null}
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-title font-semibold tracking-[-0.01em] text-near-ink">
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
