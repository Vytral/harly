import { getTranslations } from "next-intl/server";

import { StatTile, StatTileRow } from "@/components/ui/stat-tile";
import { getPipelineSummary } from "@/features/pipeline/data";
import { getWorkspaceContext } from "@/features/workspaces/context";

/**
 * Pipeline health, as one row of compact tiles above the board or list.
 *
 * Was a card with a brain-circuit icon, an AI-written narrative paragraph
 * ("Have 5 active candidates with 3 strong yes; 2 unscored and 5 stalled 14+
 * days,prioritize follow-ups to move decisions.") and four bordered stat tiles.
 * Three problems: the board is the point of this page and this pushed it below
 * the fold; the narrative restated numbers that were already on screen two
 * inches lower; and it cost an LLM call on every page load to do so.
 *
 * The board itself now shows counts per column, so this only carries what the
 * columns cannot: how many are stuck, and how many nobody has rated.
 */
export async function PipelineSummaryCard({ jobId }: { jobId: string }) {
  await getWorkspaceContext();
  const summary = await getPipelineSummary(jobId);
  const t = await getTranslations("features.pipeline.PipelineSummaryCard");

  if (!summary || summary.totalActive === 0) return null;

  const topFits =
    summary.byRecommendation.strong_yes + summary.byRecommendation.yes;

  return (
    <StatTileRow label={t("label")}>
      <StatTile size="compact" label={t("active")} value={summary.totalActive} />
      <StatTile size="compact" label={t("ratedGoodFit")} value={topFits} muted={topFits === 0} />
      <StatTile size="compact" label={t("notRated")} value={summary.unscored} muted={summary.unscored === 0} />
      <StatTile
        size="compact"
        label={t("overSla")}
        value={summary.stalledCandidates}
        muted={summary.stalledCandidates === 0}
        hint={summary.stalledCandidates > 0 ? t("overSlaHint") : undefined}
      />
    </StatTileRow>
  );
}
