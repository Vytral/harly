"use client";

import { useTranslations } from "next-intl";
import { Check, Route, X } from "lucide-react";

import { Card, CardHeader } from "@/components/ui/card";
import type { ProgressStep } from "@/features/candidates/application-summary";
import { useApplicationStatusLabel, useStageLabel } from "@/features/pipeline/use-labels";
import { ShortDate } from "@/lib/date-hydration";
import { cn } from "@/lib/utils";

/**
 * Application progress (right rail): the job's open stages top to bottom, the
 * ones passed with a check and the date the application entered them, the
 * current one in ink, the rest hollow. A closed application ends on its
 * outcome. Built from the job's stored stages, so a customised pipeline shows
 * its own steps.
 */
export function ApplicationProgressCard({
  steps,
  status,
  closedAt,
}: {
  steps: readonly ProgressStep[];
  status: "active" | "hired" | "rejected" | "withdrawn";
  /** When a closed application got its outcome. */
  closedAt: string | null;
}) {
  const t = useTranslations("features.candidates.progress");
  const stageLabel = useStageLabel();
  const statusLabel = useApplicationStatusLabel();
  if (steps.length === 0) return null;
  const current = steps.find((step) => step.state === "current");
  const closed = status !== "active";

  return (
    <Card className="gap-4">
      <CardHeader icon={Route} title={t("title")} />
      <ol
        aria-label={t("label", {
          label: current ? stageLabel(current.stage.name) : statusLabel(status),
        })}
        className="flex flex-col px-5"
      >
        {steps.map((step, index) => {
          const last = index === steps.length - 1 && !closed;
          return (
            <li key={step.stage.id} className="flex gap-3">
              <div className="flex flex-col items-center">
                <Marker state={step.state} />
                {last ? null : (
                  <span
                    aria-hidden
                    className={cn(
                      "w-px flex-1",
                      step.state === "done" ? "bg-near-ink/30" : "bg-hairline",
                    )}
                  />
                )}
              </div>
              <div
                aria-current={step.state === "current" ? "step" : undefined}
                className="flex min-w-0 flex-1 items-baseline justify-between gap-3 pb-3"
              >
                <span
                  className={cn(
                    "truncate text-body",
                    step.state === "current" && "font-semibold text-near-ink",
                    step.state === "done" && "text-near-ink",
                    step.state === "todo" && "text-soft-ink",
                  )}
                >
                  {stageLabel(step.stage.name)}
                  <span className="sr-only">
                    {" "}
                    {step.state === "done" ? t("done") : step.state === "current" ? t("current") : t("todo")}
                  </span>
                </span>
                {step.enteredAt ? (
                  <span className="shrink-0 text-caption text-soft-ink tabular-nums">
                    <ShortDate value={step.enteredAt} />
                  </span>
                ) : null}
              </div>
            </li>
          );
        })}
        {closed ? (
          <li className="flex gap-3">
            <span
              aria-hidden
              className={cn(
                "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full",
                status === "hired" ? "bg-success-olive text-pure-snow" : "bg-danger-rust/10 text-danger-ink",
                status === "withdrawn" && "bg-neutral-wash text-neutral-ink",
              )}
            >
              {status === "hired" ? <Check className="size-3" strokeWidth={2.5} /> : <X className="size-3" strokeWidth={2.5} />}
            </span>
            <div className="flex min-w-0 flex-1 items-baseline justify-between gap-3">
              <span className="text-body font-semibold text-near-ink">{statusLabel(status)}</span>
              {closedAt ? (
                <span className="shrink-0 text-caption text-soft-ink tabular-nums">
                  <ShortDate value={closedAt} />
                </span>
              ) : null}
            </div>
          </li>
        ) : null}
      </ol>
    </Card>
  );
}

function Marker({ state }: { state: ProgressStep["state"] }) {
  if (state === "done") {
    return (
      <span
        aria-hidden
        className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full bg-near-ink text-pure-snow"
      >
        <Check className="size-3" strokeWidth={2.5} />
      </span>
    );
  }
  return (
    <span
      aria-hidden
      className={cn(
        "mt-0.5 size-4 shrink-0 rounded-full border-2",
        state === "current" ? "border-[5px] border-near-ink bg-card" : "border-mist-border bg-card",
      )}
    />
  );
}
