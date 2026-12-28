"use client";

import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";

import type { DowngradeReport } from "@harly/db/downgrade";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";

import { downgradeAction } from "./downgrade-actions";

export function DowngradeCard({ prepared }: { prepared: boolean }) {
  const t = useTranslations("features.updates.downgradeCard");
  const [report, setReport] = useState<DowngradeReport | null>(null);
  const [checked, setChecked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [pending, start] = useTransition();

  const run = (action: "check" | "prepare" | "restore") =>
    start(async () => {
      setConfirming(false);
      const result = await downgradeAction(action);
      setChecked(action === "check");
      setError(result.ok ? null : result.error);
      setReport(result.ok ? result.report : null);
    });

  return (
    <Card id="rollback" className="gap-3 p-6">
      <h2 className="text-sm font-semibold">{t("title")}</h2>
      <p className="text-sm text-muted-foreground">{prepared ? t("prepared") : t("description")}</p>
      <div className="flex flex-wrap gap-2">
        {prepared ? (
          <Button size="sm" variant="outline" disabled={pending} onClick={() => run("restore")}>
            {t("restore")}
          </Button>
        ) : (
          <>
            <Button size="sm" variant="outline" disabled={pending} onClick={() => run("check")}>
              {t("check")}
            </Button>
            <Button
              size="sm"
              variant={confirming ? "destructive" : "outline"}
              disabled={pending}
              onClick={() => (confirming ? run("prepare") : setConfirming(true))}
            >
              {confirming ? t("confirm") : t("prepare")}
            </Button>
          </>
        )}
      </div>
      {error ? (
        <p role="alert" className="text-sm text-danger-rust">
          {error}
        </p>
      ) : null}
      {report ? <DowngradeResult report={report} checked={checked} /> : null}
    </Card>
  );
}

/** What the last action changed, or would change. A check that finds nothing says so. */
export function DowngradeResult({ report, checked }: { report: DowngradeReport; checked: boolean }) {
  const t = useTranslations("features.updates.downgradeCard");
  const changes = Object.entries(report.changes);
  if (checked && changes.length === 0 && report.notices.length === 0) {
    return (
      <p role="status" className="text-sm">
        {t("nothingToChange")}
      </p>
    );
  }
  return (
    <ul aria-live="polite" className="list-disc space-y-1 pl-5 text-sm">
      {changes.map(([rule, count]) => (
        <li key={rule}>{t("change", { rule: t(`rules.${rule}`), count })}</li>
      ))}
      {report.notices.map(({ code, values }, index) => (
        <li key={index}>{t(`notices.${code}`, values)}</li>
      ))}
    </ul>
  );
}
