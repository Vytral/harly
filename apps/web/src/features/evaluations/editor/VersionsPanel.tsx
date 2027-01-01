"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { StatusPill } from "@/components/ui/status-pill";
import { useSafeTransition } from "@/components/ui/use-safe-transition";

import type { CriteriaVersionSummary } from "../criteria";
import { criterionName } from "../default-names";
import { versionChangesAction } from "./actions";
import { CriteriaDiffList } from "./parts";
import { useViewerTimeZone } from "@/lib/date-hydration";

type Changes = Extract<Awaited<ReturnType<typeof versionChangesAction>>, { success: true }>["data"];

export function VersionsPanel({
  jobId,
  versions,
  canEdit,
  onRestore,
}: {
  jobId: string;
  versions: CriteriaVersionSummary[];
  canEdit: boolean;
  onRestore: (version: CriteriaVersionSummary) => void;
}) {
  const viewerZone = useViewerTimeZone();
  const t = useTranslations("features.criteriaEditor.versions");
  const tName = useTranslations("features.criteriaEditor.defaultNames");
  const locale = useLocale();
  const [shown, setShown] = useState<Record<string, Changes | undefined>>({});
  const [error, setError] = useState<string | null>(null);
  const [pending, start, failure] = useSafeTransition();

  if (versions.length === 0) return <Card className="p-5 text-[13.5px] text-soft-ink">{t("empty")}</Card>;

  function toggle(rubricId: string) {
    if (shown[rubricId]) return setShown({ ...shown, [rubricId]: undefined });
    start(async () => {
      const result = await versionChangesAction({ jobId, rubricId });
      if (result.success) setShown((current) => ({ ...current, [rubricId]: result.data }));
      else setError(result.error);
    });
  }

  return (
    <div className="space-y-2">
      {error || failure ? <p role="alert" className="text-[13px] text-danger-rust">{error ?? failure?.message}</p> : null}
      <ol className="space-y-2">
        {versions.map((version) => {
          const changes = shown[version.rubricId];
          const date = version.publishedAt
            ? new Intl.DateTimeFormat(locale, { timeZone: viewerZone, dateStyle: "medium", timeStyle: "short" }).format(new Date(version.publishedAt))
            : null;
          return (
            <li key={version.rubricId}>
              <Card className="gap-3 p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-[15px] font-semibold text-near-ink">{t("version", { version: version.version })}</h2>
                  {version.status === "published" ? <StatusPill size="sm" tone="success">{t("current")}</StatusPill> : null}
                  <span className="text-[12.5px] text-soft-ink">
                    {[date, version.publishedBy?.name, t("count", { count: version.criteriaCount })].filter(Boolean).join(" · ")}
                  </span>
                </div>
                {version.note ? <p className="whitespace-pre-line break-words text-[13.5px] text-near-ink">{version.note}</p> : null}
                <div className="flex flex-wrap gap-2">
                  <Button type="button" variant="outline" size="sm" aria-expanded={Boolean(changes)} disabled={pending} onClick={() => toggle(version.rubricId)}>
                    {changes ? t("hide") : t("show")}
                  </Button>
                  {canEdit ? (
                    <Button type="button" variant="outline" size="sm" onClick={() => onRestore(version)}>{t("restore")}</Button>
                  ) : null}
                </div>
                {changes ? (
                  changes.diff ? (
                    <CriteriaDiffList diff={changes.diff} />
                  ) : (
                    <ul className="space-y-1 text-[13px] text-near-ink">
                      {changes.criteria.map((item) => (
                        <li key={item.key} className="break-words">{criterionName(item, tName)}</li>
                      ))}
                    </ul>
                  )
                ) : null}
              </Card>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
