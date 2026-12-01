import Link from "next/link";
import { useTranslations } from "next-intl";
import type { Route } from "next";
import { Hourglass } from "lucide-react";

import { UserAvatar } from "@/components/ui/UserAvatar";
import type { NoMovementItem } from "@/features/dashboard/no-movement";
import { candidateHref, DIRECTORY_ORIGIN } from "@/features/candidates/origin";
import { stageLabel } from "@/features/pipeline/stage-label";
import { TONE_TEXT_CLASS } from "@/lib/status-tone";
import { Tile, TileLink, TileMoreLink } from "./primitives";
import { CardHeader } from "@/components/ui/card";

export const NO_MOVEMENT_HREF = "/dashboard/candidates?mine=1&stalled=1";

/**
 * My applications that have sat in a stage longer than its SLA. The header
 * count is the real total and "View all" opens the same set in the candidates
 * directory; each row opens that application. Home hides the card when
 * nothing is past its SLA.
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
        icon={Hourglass}
        title={t("pastSlaTitle")}
        count={data.total}
        action={<TileLink href={NO_MOVEMENT_HREF as Route}>{t("viewAll")}</TileLink>}
      />
      <div className="flex flex-1 flex-col px-2 pb-3 pt-3">
        <ul className="flex flex-1 flex-col gap-0.5">
          {data.items.map((item) => (
            <li key={item.applicationId}>
              <Link
                href={candidateHref(item.candidateId, DIRECTORY_ORIGIN, item.applicationId) as Route}
                className="flex min-w-0 items-center gap-3 rounded-[var(--radius-md)] px-3 py-2.5 transition-colors hover:bg-row-wash focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
              >
                <UserAvatar name={item.name} src={item.avatarUrl} fallbackSrcs={item.avatarFallbackSrcs} size="sm" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-body font-medium text-near-ink" title={item.name}>
                    {item.name}
                  </p>
                  <p className="truncate text-caption text-soft-ink">
                    {item.job} · {stageLabel(item.stage, tStages)}
                  </p>
                </div>
                <p className={`shrink-0 text-right text-caption tabular-nums ${TONE_TEXT_CLASS.warning}`}>
                  {t("daysOverSla", { days: item.daysInStage, sla: item.slaDays })}
                </p>
              </Link>
            </li>
          ))}
        </ul>
        {data.total > data.items.length ? (
          <TileMoreLink href={NO_MOVEMENT_HREF as Route}>
            {t("more", { count: data.total - data.items.length })}
          </TileMoreLink>
        ) : null}
      </div>
    </Tile>
  );
}
