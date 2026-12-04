import Link from "next/link";
import type { Route } from "next";
import type { ReactNode } from "react";
import { ArrowLeft } from "lucide-react";

import { cn } from "@/lib/utils";

/**
 * The one page header (DESIGN.md, "Page header"):
 *
 * ```
 * ← Back to <parent>          13/500 soft ink (detail pages only)
 * <Title> [status]            28/36 display
 * <meta · meta · meta>        13 px soft ink
 *                 [secondary] [secondary] [Primary] [⋯]
 * [tabs]                      underline, 16 px below
 * ```
 *
 * Index pages pass a title and actions only. `description` is for a line that
 * carries data or says what the page is for in settings; it is not a tagline.
 * Actions: at most one ink primary and two secondary buttons, the rest in a
 * `⋯` menu. On detail pages the primary is the next step for the state.
 */
export type PageHeaderBack = { href: Route; label: string };

export function PageHeader({
  back,
  backAside,
  leading,
  title,
  status: statusProp,
  titleBadge,
  meta,
  description,
  actions,
  tabs,
  className,
}: {
  /** Back link above the title (detail pages). */
  back?: PageHeaderBack;
  /** Right side of the back-link row (e.g. a record pager). */
  backAside?: ReactNode;
  /** Before the title block, e.g. the record's avatar. */
  leading?: ReactNode;
  title: ReactNode;
  /** Inline status, usually a `StatusPill`. */
  status?: ReactNode;
  /** Older name for `status`, kept for the pages that still pass it. */
  titleBadge?: ReactNode;
  /**
   * Meta line under the title. Pass an array to join the items with a middle
   * dot; empty items are skipped.
   */
  meta?: ReactNode | ReactNode[];
  /** One line under the title for settings and other non-record pages. */
  description?: ReactNode;
  actions?: ReactNode;
  /** Underline tabs (`Tabs`, `TabBar` or `LinkTabs`) under the header. */
  tabs?: ReactNode;
  className?: string;
}) {
  const status = statusProp ?? titleBadge;
  const metaItems = Array.isArray(meta) ? meta.filter((item) => item !== null && item !== undefined && item !== false && item !== "") : null;
  return (
    <header data-slot="page-header" className={cn("flex flex-col gap-4", className)}>
      <div className="flex flex-col gap-2">
        {back || backAside ? (
          <div className="flex min-h-6 items-center justify-between gap-3">
            {back ? (
              <Link
                href={back.href}
                className="inline-flex w-fit items-center gap-1.5 rounded-sm text-small font-medium text-soft-ink transition-colors hover:text-near-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
              >
                <ArrowLeft aria-hidden className="size-3.5" />
                {back.label}
              </Link>
            ) : (
              <span />
            )}
            {backAside}
          </div>
        ) : null}
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
          <div className="flex min-w-0 items-center gap-4">
            {leading ? <div className="shrink-0">{leading}</div> : null}
            <div className="min-w-0">
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
              <h1 className="font-display min-w-0 break-words text-page text-near-ink">{title}</h1>
              {status}
            </div>
            {metaItems ? (
              metaItems.length > 0 ? (
                <p className="mt-1 flex flex-wrap items-center gap-x-1.5 text-small text-soft-ink">
                  {metaItems.map((item, index) => (
                    <span key={index} className="inline-flex items-center gap-x-1.5">
                      {index > 0 ? <span aria-hidden className="text-faint-ink">·</span> : null}
                      {item}
                    </span>
                  ))}
                </p>
              ) : null
            ) : meta ? (
              <div className="mt-1 text-small text-soft-ink">{meta}</div>
            ) : null}
            {description ? (
              <p className="mt-1 max-w-2xl text-body text-soft-ink">{description}</p>
            ) : null}
            </div>
          </div>
          {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
        </div>
      </div>
      {tabs}
    </header>
  );
}
