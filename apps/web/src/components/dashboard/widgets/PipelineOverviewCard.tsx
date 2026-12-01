import Link from "next/link";
import { useTranslations } from "next-intl";
import type { Route } from "next";
import { GitBranch } from "lucide-react";

import type { PipelineOverview } from "@/features/dashboard/widgets";
import { Tile, TileLink} from "./primitives";
import { PipelineJobSelect } from "./PipelineJobSelect";
import { stageLabel } from "@/features/pipeline/stage-label";
import { CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";

/**
 * Funnel lanes, Applied to Hired. Token-based (dark-mode safe): quiet neutrals
 * build toward ink, and Hired is the one live event so it takes the signal.
 */
const LANE_COLORS = [
  "bg-quiet-mist",
  "bg-status-quiet-ink",
  "bg-soft-ink",
  "bg-near-ink",
  "bg-chartreuse-signal",
];

const laneColor = (i: number) => LANE_COLORS[i % LANE_COLORS.length];

export function PipelineOverviewCard({
  data,
  className,
}: {
  data: PipelineOverview;
  className?: string;
}) {
  const t = useTranslations("shell.pipelineOverview");
  const tStages = useTranslations("labels.pipeline.stages");
  // The pipeline page reads `?job=`; keep the job chosen here when leaving.
  const pipelineHref = (
    data.selected ? `/dashboard/pipeline?job=${data.selected.id}` : "/dashboard/pipeline"
  ) as Route;
  // The pipeline page has no per-stage filter, so a stage opens the same job as
  // a board, where its column sits.
  const boardHref = `${pipelineHref}&view=board` as Route;

  return (
    <Tile className={className}>
      <CardHeader className="pt-5"
        icon={GitBranch}
        title={t("title")}
        action={<TileLink href={pipelineHref}>{t("view")}</TileLink>}
      />
      <div className="flex flex-1 flex-col gap-4 px-5 pb-5 pt-4">
        {data.selected ? (
          <>
            <p className="truncate text-[14px] font-medium text-near-ink">{data.selected.title}</p>

            {/* Segmented funnel bar */}
            <div className="flex h-2 w-full gap-1 overflow-hidden">
              {data.total > 0 ? (
                data.stages.map((stage, i) =>
                  stage.count > 0 ? (
                    <div
                      key={stage.name}
                      className={`h-full rounded-full ${laneColor(i)}`}
                      style={{ width: `${(stage.count / data.total) * 100}%` }}
                    />
                  ) : null,
                )
              ) : (
                <div className="h-full w-full rounded-full bg-card-inset" />
              )}
            </div>

            {/* Stage counts */}
            <div className="grid grid-cols-5 gap-2">
              {data.stages.map((stage, i) => (
                <Link
                  key={stage.name}
                  href={boardHref}
                  className="min-w-0 rounded-[var(--radius-md)] transition-colors hover:bg-row-wash focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
                >
                  <div className="flex items-center gap-1.5">
                    <span className={`size-1.5 shrink-0 rounded-full ${laneColor(i)}`} />
                    <span className="truncate text-xs text-soft-ink">
                      {stageLabel(stage.name, tStages)}
                    </span>
                  </div>
                  <p className="font-display mt-1 text-[24px] leading-none tabular-nums text-near-ink">
                    {stage.count}
                  </p>
                </Link>
              ))}
            </div>

            <div className="mt-auto pt-1">
              <PipelineJobSelect jobs={data.jobs} selectedId={data.selected.id} />
            </div>
          </>
        ) : (
          <EmptyState
            variant="filtered"
            className="py-8"
            icon={GitBranch}
            title={t("emptyTitle")}
            description={t("emptyText")}
            action={{ label: t("create"), href: "/dashboard/jobs/new" as Route }}
          />
        )}
      </div>
    </Tile>
  );
}
