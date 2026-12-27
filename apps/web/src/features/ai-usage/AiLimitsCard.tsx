"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useSafeTransition } from "@/components/ui/use-safe-transition";
import { toast } from "@/lib/notification-island/toast";

import { saveAiLimitsAction, testAiModelAction, type AiModelTestResult } from "./actions";

const toNumber = (value: string) => (value.trim() === "" ? null : Number(value));

export function AiLimitsCard({
  limit,
  concurrency,
  warningPercent,
}: {
  limit: number | null;
  concurrency: number | null;
  warningPercent: number;
}) {
  const t = useTranslations("features.aiUsage.settings");
  const router = useRouter();
  const [monthly, setMonthly] = useState(limit === null ? "" : String(limit));
  const [parallel, setParallel] = useState(concurrency === null ? "" : String(concurrency));
  const [saving, startSave] = useSafeTransition();
  const [testing, startTest] = useSafeTransition();
  const [result, setResult] = useState<AiModelTestResult | null>(null);

  function save(event: React.FormEvent) {
    event.preventDefault();
    startSave(async () => {
      const saved = await saveAiLimitsAction({
        monthlyTokenLimit: toNumber(monthly),
        concurrency: toNumber(parallel),
      });
      if (!saved.ok) {
        toast.error(saved.error);
        return;
      }
      toast.success(t("saved"));
      router.refresh();
    });
  }

  return (
    <Card id="ai-limits" className="gap-4 p-5">
      <form onSubmit={save} className="space-y-4">
        <div className="space-y-1.5" id="ai-monthly-limit">
          <Label htmlFor="ai-monthly-limit-input">{t("limit")}</Label>
          <Input
            id="ai-monthly-limit-input"
            type="number"
            inputMode="numeric"
            min={1}
            step={1}
            value={monthly}
            onChange={(event) => setMonthly(event.target.value)}
            placeholder={t("limitNone")}
            aria-describedby="ai-monthly-limit-help"
            className="max-w-60"
          />
          <p id="ai-monthly-limit-help" className="max-w-prose text-[13px] text-soft-ink">
            {t("limitHelp", { percent: warningPercent })}
          </p>
        </div>
        <div className="space-y-1.5" id="ai-parallel-requests">
          <Label htmlFor="ai-parallel-input">{t("parallel")}</Label>
          <Input
            id="ai-parallel-input"
            type="number"
            inputMode="numeric"
            min={1}
            max={64}
            step={1}
            value={parallel}
            onChange={(event) => setParallel(event.target.value)}
            placeholder={t("parallelDefault")}
            aria-describedby="ai-parallel-help"
            className="max-w-60"
          />
          <p id="ai-parallel-help" className="max-w-prose text-[13px] text-soft-ink">
            {t("parallelHelp")}
          </p>
        </div>
        <Button type="submit" disabled={saving}>
          {saving ? t("saving") : t("save")}
        </Button>
      </form>
      <div className="space-y-2 border-t border-hairline pt-4" id="ai-test-model">
        <p className="max-w-prose text-[13px] text-soft-ink">{t("testHelp")}</p>
        <Button
          type="button"
          variant="outline"
          disabled={testing}
          onClick={() =>
            startTest(async () => {
              setResult(null);
              setResult(await testAiModelAction());
              router.refresh();
            })
          }
        >
          {testing ? t("testing") : t("test")}
        </Button>
        <p role="status" className="max-w-prose text-[13px]">
          {result === null
            ? null
            : result.ok
              ? `${t("testOk", { seconds: result.seconds })} ${result.reportsUsage ? t("testReports") : t("testNoUsage")}`
              : result.error}
        </p>
      </div>
    </Card>
  );
}
