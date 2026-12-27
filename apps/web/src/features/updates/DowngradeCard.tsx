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
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [pending, start] = useTransition();

  const run = (action: "check" | "prepare" | "restore") =>
    start(async () => {
      setConfirming(false);
      const result = await downgradeAction(action);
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
      {report ? (
        <ul aria-live="polite" className="list-disc space-y-1 pl-5 text-sm">
          {Object.entries(report.changes).map(([rule, count]) => (
            <li key={rule}>{t("change", { rule: t(`rules.${rule}`), count })}</li>
          ))}
          {[...report.warnings, ...report.skipped].map((line) => (
            <li key={line} lang="en">
              {line}
            </li>
          ))}
        </ul>
      ) : null}
    </Card>
  );
}
