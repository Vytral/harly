import { useTranslations } from "next-intl";
import { Check } from "lucide-react";

import { applicationStatusForStageKind } from "@harly/db/stage-kind";

import { cn } from "@/lib/utils";
import type { JobStageOption } from "@/features/pipeline/stage-options";
import { useStageLabel } from "@/features/pipeline/use-labels";

/**
 * Progress through the job's real open stages, in pipeline order: past steps
 * carry an olive check, the current one is ink/semibold and future ones go
 * quiet. Built from the stored stages of the focused application's job, so a
 * customised pipeline shows its own stages. Renders nothing when the
 * application is not in an open stage (hired, rejected, withdrawn).
 */
export function CandidateStageStepper({
  stages,
  currentStageId,
  className,
}: {
  stages: readonly JobStageOption[];
  currentStageId: string | null;
  className?: string;
}) {
  const t = useTranslations("features.candidates.stageStepper");
  const stageLabel = useStageLabel();
  const open = [...stages]
    .sort((a, b) => a.order - b.order)
    .filter((stage) => applicationStatusForStageKind(stage.kind) === "active");
  const currentIndex = open.findIndex((stage) => stage.id === currentStageId);
  if (currentIndex < 0) return null;

  return (
    <ol
      aria-label={t("progress", { label: stageLabel(open[currentIndex].name) })}
      className={cn("flex min-w-0 items-center gap-1.5 overflow-x-auto text-xs", className)}
    >
      {open.map((stage, index) => {
        const state = index < currentIndex ? "done" : index === currentIndex ? "current" : "todo";
        return (
          <li key={stage.id} className="flex shrink-0 items-center gap-1.5">
            {index > 0 ? <span aria-hidden className="h-px w-3 bg-border" /> : null}
            <span
              aria-current={state === "current" ? "step" : undefined}
              className={cn(
                "inline-flex items-center gap-1 whitespace-nowrap transition-colors duration-150",
                state === "current" && "font-semibold text-near-ink",
                state === "done" && "font-medium text-soft-ink",
                state === "todo" && "text-quiet-mist",
              )}
            >
              {state === "done" ? (
                <Check className="size-3 text-success-olive" strokeWidth={2.4} />
              ) : null}
              {stageLabel(stage.name)}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
