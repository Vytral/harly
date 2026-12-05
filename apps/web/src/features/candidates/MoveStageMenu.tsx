"use client";

import { useTranslations } from "next-intl";
import { Check, ChevronDown } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ariaKeys, withHint } from "@/components/dashboard/shortcuts/catalog";
import type { JobStageOption } from "@/features/pipeline/stage-options";
import { terminalOutcomeOfStage } from "@/features/pipeline/terminal-stage";
import { useStageLabel } from "@/features/pipeline/use-labels";
import { cn } from "@/lib/utils";

/**
 * Moves the application in focus. A split button: the main part advances to the
 * next open stage (when there is one), the chevron lists EVERY active stage of
 * the job. Choosing a hired, rejected or withdrawn stage is handed to
 * `onSelect` like any other, and the caller routes it to the rejection dialog
 * or a confirmation instead of moving silently.
 */
export function MoveStageMenu({
  stages,
  currentStageId,
  nextStage,
  pending,
  onSelect,
  open,
  onOpenChange,
  size = "sm",
  className,
  extraActions,
}: {
  stages: readonly JobStageOption[];
  currentStageId: string | null;
  /** The next open stage, offered as the one-click action. */
  nextStage: JobStageOption | null;
  pending: boolean;
  onSelect: (stage: JobStageOption) => void;
  /** Controlled open state, so the "move" shortcut can open the menu. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  size?: "sm" | "default";
  className?: string;
  /** Combined steps listed above the stages (e.g. "Move to Offer and draft offer"). */
  extraActions?: ReadonlyArray<{ key: string; label: string; onSelect: () => void }>;
}) {
  const t = useTranslations("features.candidates.moveStageMenu");
  const stageLabel = useStageLabel();
  const ordered = [...stages].sort((a, b) => a.order - b.order);
  const openStages = ordered.filter((stage) => !terminalOutcomeOfStage(stage));
  const closing = ordered.filter((stage) => terminalOutcomeOfStage(stage));
  if (ordered.length === 0) return null;

  const item = (stage: JobStageOption) => {
    const outcome = terminalOutcomeOfStage(stage);
    const isCurrent = stage.id === currentStageId;
    return (
      <DropdownMenuItem
        key={stage.id}
        disabled={isCurrent || pending}
        variant={outcome === "rejected" ? "destructive" : "default"}
        onSelect={() => onSelect(stage)}
      >
        <span className="min-w-0 flex-1 truncate">{stageLabel(stage.name)}</span>
        {isCurrent ? (
          <>
            <Check className="size-4" aria-hidden />
            <span className="sr-only">{t("currentStage")}</span>
          </>
        ) : null}
      </DropdownMenuItem>
    );
  };

  return (
    <div className={cn("inline-flex", className)}>
      {nextStage ? (
        <Button
          size={size}
          disabled={pending}
          onClick={() => onSelect(nextStage)}
          className="min-w-0 flex-1 rounded-r-none"
          title={withHint(t("moveTo", { stage: stageLabel(nextStage.name) }), "candidate.move")}
        >
          <span className="truncate">
            {pending ? t("moving") : t("moveTo", { stage: stageLabel(nextStage.name) })}
          </span>
        </Button>
      ) : null}
      <DropdownMenu open={open} onOpenChange={onOpenChange}>
        <DropdownMenuTrigger asChild>
          <Button
            size={size}
            variant={nextStage ? "default" : "outline"}
            disabled={pending}
            aria-label={t("chooseStage")}
            aria-keyshortcuts={ariaKeys("candidate.move")}
            className={cn(
              "gap-1.5",
              nextStage && "rounded-l-none border-l border-primary-foreground/25 px-2",
              !nextStage && "max-sm:flex-1",
            )}
          >
            {nextStage ? null : <span>{t("moveToStage")}</span>}
            <ChevronDown className="size-4" aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-52">
          {extraActions?.map((action) => (
            <DropdownMenuItem key={action.key} disabled={pending} onSelect={action.onSelect}>
              {action.label}
            </DropdownMenuItem>
          ))}
          {extraActions?.length ? <DropdownMenuSeparator /> : null}
          {openStages.map(item)}
          {openStages.length > 0 && closing.length > 0 ? <DropdownMenuSeparator /> : null}
          {closing.map(item)}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
