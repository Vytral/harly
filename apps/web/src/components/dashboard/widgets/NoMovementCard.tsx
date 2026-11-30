import Link from "next/link";
import { useTranslations } from "next-intl";
import type { Route } from "next";

import { Badge } from "@/components/ui/badge";
import { UserAvatar } from "@/components/ui/UserAvatar";
import type { NoMovementItem } from "@/features/dashboard/no-movement";
import { candidateHref, DIRECTORY_ORIGIN } from "@/features/candidates/origin";
import { stageLabel } from "@/features/pipeline/stage-label";
import { Tile, TileLink} from "./primitives";
import { CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";

export const NO_MOVEMENT_HREF = "/dashboard/candidates?mine=1&stalled=1";

/**
 * My applications that have sat in a stage longer than its SLA. The header
 * count is the real total and "View all" opens the same set in the candidates
 * directory; each row opens that application.
 */
export function NoMovementCard({
  data,
  className,
}: {
  data: { total: number; items: NoMovementItem[] };
  className?: string;
}) {
  const t = useTranslations("shell.noMovement");
  const tStages = useTranslations("labels.pipeline.stages");
  return (
    <Tile className={className}>
      <CardHeader className="pt-5"
        title={t("title")}
        count={data.total}
        action={<TileLink href={NO_MOVEMENT_HREF as Route}>{t("viewAll")}</TileLink>}
      />
      <div className="flex flex-1 flex-col px-2 pb-3 pt-3">
        {data.items.length > 0 ? (
          <ul className="flex flex-1 flex-col gap-0.5">
            {data.items.map((item) => (
              <li
                key={item.applicationId}
                className="rounded-[var(--radius-md)] pr-3 transition-colors hover:bg-row-wash"
              >
                <Link
                  href={candidateHref(item.candidateId, DIRECTORY_ORIGIN, item.applicationId) as Route}
                  className="flex min-w-0 items-center gap-3 rounded-[var(--radius-md)] py-2.5 pl-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
                >
                  <UserAvatar
                    name={item.name}
                    src={item.avatarUrl}
                    fallbackSrcs={item.avatarFallbackSrcs}
                    size="sm"
                  />
                  <div className="min-w-0 flex-[1.3]">
                    <p className="truncate text-sm font-medium" title={item.name}>{item.name}</p>
                    <p className="truncate text-xs text-soft-ink" title={item.job}>{item.job}</p>
                  </div>
                  <Badge variant="secondary" className="hidden shrink-0 sm:inline-flex">
                    {stageLabel(item.stage, tStages)}
                  </Badge>
                  <p className="w-28 shrink-0 text-right text-xs text-danger-rust">
                    {t("days", { days: item.daysInStage, sla: item.slaDays })}
                  </p>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState variant="inline" className="px-3" title={t("empty")} />
        )}
        {data.total > data.items.length ? (
          <Link
            href={NO_MOVEMENT_HREF as Route}
            className="mx-3 mt-1 rounded-[var(--radius-md)] px-3 py-2.5 text-center text-xs font-medium text-soft-ink transition hover:bg-row-wash"
          >
            {t("more", { count: data.total - data.items.length })}
          </Link>
        ) : null}
      </div>
    </Tile>
  );
}
