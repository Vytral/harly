"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/dashboard/shortcuts";
import { stageLabel } from "@/features/pipeline/stage-label";
import type { RejectionReasonOption } from "@/features/rejection-reasons/shared";
import { cn } from "@/lib/utils";

import type { ReviewStage } from "./shared";

const OPTION =
  "flex w-full items-center gap-2.5 rounded-[var(--radius-inner)] border px-3 py-2 text-left text-[14px] text-near-ink outline-none focus-visible:ring-2 focus-visible:ring-near-ink";

/** A digit picks by position. Escape closes, inside the panel, without leaving the session. */
function panelKeys(
  event: React.KeyboardEvent,
  count: number,
  pick: (index: number) => void,
  cancel: () => void,
) {
  if (event.key === "Escape") {
    event.preventDefault();
    cancel();
    return;
  }
  if (event.metaKey || event.ctrlKey || event.altKey || event.repeat) return;
  const index = Number(event.key) - 1;
  if (Number.isInteger(index) && index >= 0 && index < count) {
    event.preventDefault();
    pick(index);
  }
}

/** Reject in place: a number picks the reason, Enter confirms. */
export function RejectPanel({
  name,
  reasons,
  hasSentOffer,
  busy,
  onConfirm,
  onCancel,
  children,
}: {
  name: string;
  reasons: RejectionReasonOption[];
  hasSentOffer: boolean;
  busy: boolean;
  onConfirm: (reasonCode: string, acknowledged: boolean) => void;
  onCancel: () => void;
  /** What the candidate will receive, said again where the decision is made. */
  children: React.ReactNode;
}) {
  const t = useTranslations("features.reviewSession.reject");
  const [reason, setReason] = useState<string | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const ready = Boolean(reason) && (!hasSentOffer || acknowledged) && !busy;

  useEffect(() => panel.current?.focus(), []);

  return (
    <div
      ref={panel}
      tabIndex={-1}
      role="group"
      aria-labelledby={titleId}
      className="space-y-3 outline-none"
      onKeyDown={(event) => {
        if (event.key === "Enter" && !event.repeat) {
          // Cancel and the checkbox keep their own Enter.
          const own = (event.target as HTMLElement).closest("[data-own-enter]");
          if (own) return;
          event.preventDefault();
          if (ready) onConfirm(reason!, acknowledged);
          return;
        }
        panelKeys(event, reasons.length, (index) => setReason(reasons[index]!.code), onCancel);
      }}
    >
      <p id={titleId} className="text-[15px] font-semibold text-near-ink">
        {t("title", { name })}
      </p>
      <p className="text-[12.5px] text-soft-ink">{t("hint")}</p>
      <div role="radiogroup" aria-label={t("reason")} className="grid gap-1.5 sm:grid-cols-2">
        {reasons.map((option, index) => (
          <button
            key={option.code}
            type="button"
            role="radio"
            aria-checked={reason === option.code}
            onClick={() => setReason(option.code)}
            className={cn(OPTION, reason === option.code ? "border-near-ink bg-card-inset" : "border-hairline")}
          >
            {index < 9 ? <Kbd>{index + 1}</Kbd> : null}
            {option.label}
          </button>
        ))}
      </div>
      {hasSentOffer ? (
        <label data-own-enter className="flex items-start gap-2 text-[13.5px] text-destructive">
          <input
            type="checkbox"
            checked={acknowledged}
            onChange={(event) => setAcknowledged(event.target.checked)}
            className="mt-1"
          />
          {t("acknowledgeOffer")}
        </label>
      ) : null}
      {children}
      <div className="flex justify-end gap-2">
        <Button data-own-enter variant="outline" size="sm" onClick={onCancel}>
          {t("cancel")}
        </Button>
        <Button
          data-own-enter
          variant="destructive"
          size="sm"
          disabled={!ready}
          onClick={() => onConfirm(reason!, acknowledged)}
        >
          {t("confirm", { name })}
        </Button>
      </div>
    </div>
  );
}

export function MovePanel({
  name,
  stages,
  busy,
  onPick,
  onCancel,
}: {
  name: string;
  stages: ReviewStage[];
  busy: boolean;
  onPick: (stageId: string) => void;
  onCancel: () => void;
}) {
  const t = useTranslations("features.reviewSession.move");
  const tStages = useTranslations("labels.pipeline.stages");
  const panel = useRef<HTMLDivElement>(null);
  const titleId = useId();

  useEffect(() => panel.current?.focus(), []);

  return (
    <div
      ref={panel}
      tabIndex={-1}
      role="group"
      aria-labelledby={titleId}
      className="space-y-3 outline-none"
      onKeyDown={(event) =>
        panelKeys(event, stages.length, (index) => !busy && onPick(stages[index]!.id), onCancel)
      }
    >
      <p id={titleId} className="text-[15px] font-semibold text-near-ink">
        {t("title", { name })}
      </p>
      <div className="grid gap-1.5 sm:grid-cols-2">
        {stages.map((stage, index) => (
          <button
            key={stage.id}
            type="button"
            disabled={busy}
            onClick={() => onPick(stage.id)}
            className={cn(OPTION, "border-hairline hover:bg-card-inset")}
          >
            {index < 9 ? <Kbd>{index + 1}</Kbd> : null}
            {stageLabel(stage.name, tStages)}
          </button>
        ))}
      </div>
      <div className="flex justify-end">
        <Button variant="outline" size="sm" onClick={onCancel}>
          {t("cancel")}
        </Button>
      </div>
    </div>
  );
}
