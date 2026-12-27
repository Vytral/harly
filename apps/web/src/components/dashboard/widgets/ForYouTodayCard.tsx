import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import type { Route } from "next";
import {
  CalendarClock,
  ClipboardCheck,
  FileCheck,
  FileQuestion,
  FileSignature,
  Hourglass,
  ListChecks,
  ListTodo,
  MessageSquare,
  MessagesSquare,
  Reply,
  Send,
  type LucideIcon,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import type { Work, WorkKind } from "@/features/work/counts";
import { Tile, TileHeader, EmptyHint } from "./primitives";

const ICONS: Record<WorkKind, LucideIcon> = {
  review: ClipboardCheck,
  replies: Reply,
  followUps: Send,
  interviews: CalendarClock,
  feedbackOwed: MessageSquare,
  feedbackAsked: MessagesSquare,
  stalled: Hourglass,
  offerApprovals: FileSignature,
  offerRequests: FileQuestion,
  jobApprovals: FileCheck,
  tasks: ListChecks,
};

/**
 * "For you today": one row per kind of work waiting on the viewer. Rows with
 * nothing pending are left out, so the list is the to-do and nothing else.
 */
export function ForYouTodayCard({ work }: { work: Work }) {
  const t = useTranslations("shell.work");
  const locale = useLocale();
  const number = new Intl.NumberFormat(locale);
  return (
    <Tile>
      <TileHeader icon={ListTodo} title={t("title")} />
      {work.rows.length > 0 ? (
        <ul className="flex flex-col gap-1 px-2 pb-3 pt-3">
          {work.rows.map((row) => {
            const Icon = ICONS[row.kind];
            const count = `${number.format(row.count)}${row.capped ? "+" : ""}`;
            const label = t(`rows.${row.kind}`, { count: row.count });
            return (
              <li
                key={row.kind}
                data-work={row.kind}
                className="flex items-center gap-3 rounded-[var(--radius-md)] px-3 py-2 transition-colors hover:bg-row-wash"
              >
                <span className="grid size-10 shrink-0 place-items-center rounded-full bg-card-inset">
                  <Icon aria-hidden className="size-[18px] text-near-ink" />
                </span>
                <span className="min-w-0 flex-1 text-[14px] font-medium text-near-ink">
                  <span className="mr-1.5 font-semibold tabular-nums">{count}</span>
                  {label}
                </span>
                <Button asChild variant="outline" size="sm" className="shrink-0">
                  <Link href={row.href as Route} aria-label={t("open", { action: t(`actions.${row.kind}`), count, label })}>
                    {t(`actions.${row.kind}`)}
                  </Link>
                </Button>
              </li>
            );
          })}
        </ul>
      ) : work.failed.length === 0 ? (
        <EmptyHint
          icon={ListTodo}
          title={t("emptyTitle")}
          text={t("emptyDescription")}
          action={{ label: t("emptyAction"), href: "/dashboard/jobs" }}
        />
      ) : null}
      {work.failed.length > 0 ? (
        <p role="status" className="px-5 pb-4 pt-2 text-[13px] text-soft-ink">
          {t("failed", {
            // The kinds, not a number: none was read.
            list: new Intl.ListFormat(locale).format(work.failed.map((kind) => t(`rows.${kind}`, { count: 2 }))),
          })}
        </p>
      ) : null}
    </Tile>
  );
}
