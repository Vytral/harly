"use client";

import { CircleCheck, CircleDot, CircleHelp, CircleMinus, OctagonX } from "lucide-react";
import { useTranslations } from "next-intl";

import type { VerdictStatus } from "@/lib/evaluation/projection";
import { cn } from "@/lib/utils";

/**
 * Each verdict differs by words, icon shape and border, not by colour alone.
 * `not_met` (a finding, solid) and `insufficient_evidence` (a gap, dashed
 * question) must never read as each other.
 */
export const VERDICT_META = {
  met: { key: "verdicts.met", Icon: CircleCheck, className: "border-solid border-success-olive/50 text-success-olive" },
  partial: { key: "verdicts.partial", Icon: CircleDot, className: "border-double border-4 border-warning-clay/50 text-warning-clay" },
  not_met: { key: "verdicts.notMet", Icon: OctagonX, className: "border-solid border-2 border-danger-rust text-danger-rust" },
  insufficient_evidence: { key: "verdicts.insufficient", Icon: CircleHelp, className: "border-dashed border-soft-ink text-near-ink" },
  not_applicable: { key: "verdicts.notApplicable", Icon: CircleMinus, className: "border-dotted border-hairline text-muted-foreground" },
} as const;

export function VerdictBadge({ status, className }: { status: VerdictStatus; className?: string }) {
  const t = useTranslations("features.evaluationView");
  const { key, Icon, className: tone } = VERDICT_META[status];
  return (
    <span
      data-verdict={status}
      className={cn(
        "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold",
        tone,
        className,
      )}
    >
      <Icon aria-hidden="true" className="size-3.5 shrink-0" />
      {t(key)}
    </span>
  );
}
