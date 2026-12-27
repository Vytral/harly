"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useReturnFocus } from "@/components/ui/return-focus";
import { estimateEvaluationRunAction, startEvaluationRunAction } from "@/features/evaluations/run-actions";
import type { RunEstimate, RunRefusal } from "@/features/evaluations/run-types";
import { toast } from "@/lib/notification-island/toast";

type Estimated = { includeClosed: boolean; estimate: RunEstimate | null; problem: RunRefusal | null };

/**
 * Choose which applications to re-evaluate, see what it takes and start the run.
 * Controlled, so any screen can offer it (the job's run card, publishing criteria).
 */
export function ReevaluateDialog({
  jobId,
  open,
  onOpenChange,
  onStarted,
}: {
  jobId: string;
  open: boolean;
  onOpenChange(open: boolean): void;
  onStarted?(runId: string): void;
}) {
  const t = useTranslations("features.evaluationRuns");
  const format = useFormatter();
  const router = useRouter();
  const focus = useReturnFocus();
  const [includeClosed, setIncludeClosed] = useState(false);
  const [read, setRead] = useState<Estimated | null>(null);
  const [starting, startTransition] = useTransition();

  useEffect(() => {
    if (!open) return;
    let current = true;
    estimateEvaluationRunAction(jobId, { includeClosed }).then(
      (result) => {
        if (!current) return;
        setRead({
          includeClosed,
          estimate: result.ok ? result.estimate : null,
          problem: result.ok ? null : result.reason,
        });
      },
      () => current && setRead({ includeClosed, estimate: null, problem: "not_found" }),
    );
    return () => {
      current = false;
    };
  }, [open, jobId, includeClosed]);

  // A reading for the other scope is not an answer for this one.
  const loading = !read || read.includeClosed !== includeClosed;
  const estimate = loading ? null : read.estimate;
  const number = (value: number) => format.number(value);
  const range = (value: { min: number; max: number }) =>
    value.min === value.max ? number(value.max) : t("range", { min: number(value.min), max: number(value.max) });

  const start = () =>
    startTransition(async () => {
      try {
        const result = await startEvaluationRunAction(jobId, { includeClosed });
        if (!result.ok) {
          toast.error(t(`refused.${result.reason}`));
          return;
        }
        toast.success(t("started", { count: result.total }));
        onOpenChange(false);
        onStarted?.(result.runId);
        router.refresh();
      } catch {
        toast.error(t("failedRequest"));
      }
    });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md" onOpenAutoFocus={focus.remember} onCloseAutoFocus={focus.restore}>
        <DialogHeader>
          <DialogTitle className="pr-10">{t("dialogTitle")}</DialogTitle>
          <DialogDescription>{t("dialogDescription")}</DialogDescription>
        </DialogHeader>

        <div className="min-w-0 space-y-4 text-small text-near-ink">
          <label className="flex min-h-8 items-center gap-2">
            <Checkbox checked={includeClosed} onCheckedChange={(checked) => setIncludeClosed(checked === true)} />
            {t("includeClosed")}
          </label>

          <div aria-live="polite" aria-busy={loading || undefined}>
            {loading ? <p className="text-soft-ink">{t("estimating")}</p> : null}
            {!loading && read.problem ? <p>{t(`refused.${read.problem}`)}</p> : null}
            {estimate ? (
              <dl className="space-y-2 rounded-[var(--radius-inner)] bg-card-inset p-3">
                <Line term={t("estimate.people")}>{number(estimate.people)}</Line>
                <Line term={t("estimate.criteria")}>
                  {estimate.rubricVersion === null
                    ? t("estimate.implicit")
                    : t("estimate.version", { version: estimate.rubricVersion })}
                </Line>
                <Line term={t("estimate.engine")}>
                  {estimate.engine === "ai" ? t("estimate.ai", { model: estimate.modelId ?? "" }) : t("estimate.rules")}
                </Line>
                {estimate.engine === "ai" ? (
                  <>
                    <Line term={t("estimate.calls")}>{range(estimate.aiCalls)}</Line>
                    <Line term={t("estimate.tokens")}>{range(estimate.tokens)}</Line>
                    <Line term={t("estimate.limit")}>
                      {estimate.budget
                        ? t("estimate.left", {
                            left: number(estimate.budget.left),
                            limit: number(estimate.budget.limit),
                          })
                        : t("estimate.noLimit")}
                    </Line>
                  </>
                ) : null}
              </dl>
            ) : null}
          </div>

          {estimate?.engine === "ai" ? (
            <p className="text-soft-ink">
              {t("estimate.callsNote")}{" "}
              {estimate.tokens.basis === "history" ? t("estimate.fromHistory") : t("estimate.assumed")}
            </p>
          ) : null}
          {estimate?.engine === "rules" ? <p className="text-soft-ink">{t("estimate.rulesNote")}</p> : null}
          {estimate?.budget && estimate.budget.left < estimate.tokens.max ? (
            <p role="status" className="font-medium text-warning-clay">
              {t("estimate.overLimit")}
            </p>
          ) : null}
          {estimate?.activeRunId ? <p role="status">{t("refused.active")}</p> : null}
          <p className="text-soft-ink">{t("effects")}</p>
        </div>

        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            {t("close")}
          </Button>
          <Button
            type="button"
            onClick={start}
            disabled={starting || !estimate || estimate.people === 0 || Boolean(estimate.activeRunId)}
          >
            {starting ? t("starting") : t("start", { count: estimate?.people ?? 0 })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Line({ term, children }: { term: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap justify-between gap-x-3">
      <dt className="text-soft-ink">{term}</dt>
      <dd className="min-w-0 break-words text-right tabular-nums">{children}</dd>
    </div>
  );
}
