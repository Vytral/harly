import Link from "next/link";
import { useTranslations } from "next-intl";
import type { Route } from "next";
import { FileCheck, FileSignature } from "lucide-react";

import type { InboxItem } from "@/features/dashboard/widgets";
import { Tile, TileLink } from "./primitives";
import { StatusPill } from "@/components/ui/status-pill";
import { CardHeader } from "@/components/ui/card";

/**
 * Approval requests waiting on the viewer: jobs assigned to them to approve
 * and offers to approve. (Candidate reviews are in "Candidates needing your
 * review", so nothing is listed twice.) Home hides this card when empty.
 */
export function InboxCard({
  inbox,
  className,
}: {
  inbox: { total: number; items: InboxItem[] };
  className?: string;
}) {
  const t = useTranslations("shell.inboxCard");
  const offersOnly = inbox.items.length > 0 && inbox.items.every((item) => item.kind === "offer");
  const viewAllHref = offersOnly ? "/dashboard/offers?status=awaiting_approval" : "/dashboard/jobs";
  return (
    <Tile className={className}>
      <CardHeader className="pt-5"
        title={t("title")}
        count={inbox.total}
        action={<TileLink href={viewAllHref}>{offersOnly ? t("offers") : t("jobs")}</TileLink>}
      />
      <div className="flex flex-1 flex-col px-2 pb-3 pt-3">
        <ul className="flex flex-col gap-0.5">
          {inbox.items.map((item) => (
            <li key={item.id}>
              <Link
                href={item.href as Route}
                className="group flex items-center gap-3 rounded-[var(--radius-md)] px-3 py-2.5 transition-colors hover:bg-row-wash"
              >
                <span className="grid size-9 shrink-0 place-items-center rounded-full bg-card-inset text-near-ink">
                  {item.kind === "offer" ? (
                    <FileSignature className="size-4" strokeWidth={1.8} />
                  ) : (
                    <FileCheck className="size-4" strokeWidth={1.8} />
                  )}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium" title={item.title}>{item.title}</p>
                  <p className="truncate text-xs text-soft-ink">
                    {item.kind === "offer"
                      ? t("offerAwaitingApproval", { title: item.subtitle ?? "" })
                      : t("jobAwaitingApproval")}
                  </p>
                </div>
                <StatusPill tone={item.ageDays > 3 ? "warning" : "info"} className="shrink-0">
                  {item.ageDays <= 0 ? t("newToday") : t("waiting", { count: item.ageDays })}
                </StatusPill>
              </Link>
            </li>
          ))}
        </ul>
        {inbox.total > inbox.items.length ? (
          <Link
            href={viewAllHref as Route}
            className="mx-3 mt-1 rounded-[var(--radius-md)] px-3 py-2.5 text-center text-xs font-medium text-soft-ink transition hover:bg-row-wash"
          >
            {t("more", { count: inbox.total - inbox.items.length })}
          </Link>
        ) : null}
      </div>
    </Tile>
  );
}
