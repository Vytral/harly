import Link from "next/link";
import type { Route } from "next";
import { Inbox } from "lucide-react";
import { isValidElement, type ComponentType, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * Structural, not family-specific: Lucide and Phosphor glyphs both satisfy it,
 * so a screen keeps whichever family it already speaks.
 */
export type EmptyStateIcon = ComponentType<{ className?: string }>;

/** A link-shaped primary action. Free-form nodes are rendered as given. */
export type EmptyStateLinkAction = { href: Route; label: string };

export type EmptyStateAction = ReactNode | EmptyStateLinkAction;

/**
 * The one empty state (DESIGN.md, Density).
 *
 * An empty state has exactly two jobs: name what would be here, and say what
 * puts it there. If you cannot say what the next move is, the section probably
 * should not be rendered at all.
 *
 * Variants:
 * - `page` (default): "nothing exists yet" for a whole page or table. A dashed
 *   panel with a small icon tile, a title, a description and one action.
 * - `filtered`: "your filters excluded everything". The same content without
 *   the panel frame, so it does not read as a dead end.
 * - `inline`: inside a card that already has a frame and a title. One muted
 *   line, plus an optional link-shaped action. No icon, no artwork.
 *
 * `action` takes either a node (for example a `Button` that clears a filter)
 * or `{ href, label }` for a navigation CTA. `secondaryAction` is a node.
 */
export function EmptyState({
  icon: Icon = Inbox,
  title,
  description,
  action,
  secondaryAction,
  variant = "page",
  className,
}: {
  icon?: EmptyStateIcon;
  title: string;
  /** Required for `page` and `filtered`; `inline` shows the title only. */
  description?: ReactNode;
  action?: EmptyStateAction;
  secondaryAction?: ReactNode;
  variant?: "page" | "filtered" | "inline";
  className?: string;
}) {
  if (variant === "inline") {
    return (
      <div
        className={cn(
          "animate-empty-state flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-small text-faint-ink",
          className,
        )}
      >
        <p>{title}</p>
        {action ? renderInlineAction(action) : null}
        {secondaryAction ?? null}
      </div>
    );
  }

  return (
    <div
      className={cn(
        "animate-empty-state flex flex-col items-center px-6 py-12 text-center",
        variant === "page" && "rounded-[var(--radius-card)] border border-dashed border-mist-border bg-card",
        className,
      )}
    >
      <span className="mb-4 grid size-10 place-items-center rounded-[var(--radius-md)] bg-card-inset text-soft-ink">
        <Icon className="size-[18px]" />
      </span>
      <p className="text-title font-semibold text-near-ink">{title}</p>
      {description ? (
        <div className="mt-1 max-w-md text-body text-soft-ink">{description}</div>
      ) : null}
      {action || secondaryAction ? (
        <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
          {action ? renderAction(action) : null}
          {secondaryAction ?? null}
        </div>
      ) : null}
    </div>
  );
}

function renderAction(action: EmptyStateAction) {
  if (isLinkAction(action)) {
    return (
      <Button asChild>
        <Link href={action.href}>{action.label}</Link>
      </Button>
    );
  }
  return action;
}

function renderInlineAction(action: EmptyStateAction) {
  if (isLinkAction(action)) {
    return (
      <Link href={action.href} className="font-medium text-near-ink underline-offset-4 hover:underline">
        {action.label}
      </Link>
    );
  }
  return action;
}

function isLinkAction(action: EmptyStateAction): action is EmptyStateLinkAction {
  if (!action || typeof action !== "object") return false;
  return !isValidElement(action) && "href" in action && "label" in action;
}
