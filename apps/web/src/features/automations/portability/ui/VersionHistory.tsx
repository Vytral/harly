"use client";

import { useEffect, useState, useTransition } from "react";
import { useLocale, useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { toast } from "@/lib/notification-island/toast";

import { rollbackWorkflowAction } from "../../actions";
import { builderFieldClass } from "../../builder/field-styles";
import { diffVersionsAction, listVersionSummariesAction } from "../actions";
import type { VersionDiff, VersionSide, VersionSummary } from "../types";
import { VersionDiffView } from "./VersionDiffView";
import { useViewerTimeZone } from "@/lib/date-hydration";

const side = (value: string): VersionSide =>
  value === "draft" || value === "published" ? value : Number(value);

/** Stored versions: compare any two, or the draft with what is live, and restore one. */
export function VersionHistory({ workflowId }: { workflowId: string }) {
  const viewerZone = useViewerTimeZone();
  const t = useTranslations("features.automations.portability.history");
  const locale = useLocale();
  const [versions, setVersions] = useState<VersionSummary[]>([]);
  const [before, setBefore] = useState("");
  const [after, setAfter] = useState("draft");
  const [diff, setDiff] = useState<VersionDiff | null>(null);
  const [restoring, setRestoring] = useState<number | null>(null);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    let active = true;
    void listVersionSummariesAction(workflowId).then((result) => {
      if (!active || !result.ok) return;
      setVersions(result.data);
      setBefore(result.data.some((version) => version.live) ? "published" : String(result.data[0]?.version ?? ""));
    });
    return () => {
      active = false;
    };
  }, [workflowId]);

  if (versions.length === 0) return <p className="text-xs text-soft-ink">{t("none")}</p>;

  const date = new Intl.DateTimeFormat(locale, { timeZone: viewerZone, dateStyle: "medium", timeStyle: "short" });
  const live = versions.find((version) => version.live);

  function compare() {
    startTransition(async () => {
      const result = await diffVersionsAction(workflowId, side(before), side(after));
      if (result.ok) setDiff(result.data);
      else toast.error(result.error);
    });
  }

  function restore(version: number) {
    setRestoring(null);
    startTransition(async () => {
      const result = await rollbackWorkflowAction(workflowId, version);
      if (!result.ok) {
        toast.error(result.error ?? t("restoreFailed"));
        return;
      }
      toast.success(t("restored", { version }));
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- Restoring must replace all local buffers with the restored server draft.
      window.location.assign(`/dashboard/automations/${workflowId}`);
    });
  }

  const picker = (label: string, value: string, onChange: (next: string) => void) => (
    <label className="block min-w-0 flex-1 text-xs font-medium text-foreground">
      {label}
      <select
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
          setDiff(null);
        }}
        className={builderFieldClass({ className: "mt-1" })}
      >
        <option value="draft">{t("draft")}</option>
        {live ? <option value="published">{t("live", { version: live.version })}</option> : null}
        {versions.map((version) => (
          <option key={version.version} value={String(version.version)}>
            {t("version", { version: version.version })}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <section aria-labelledby="version-history-title">
      <h2 id="version-history-title" className="font-display text-sm font-semibold text-foreground">
        {t("title")}
      </h2>
      <p className="mt-1 text-xs text-soft-ink">{t("description")}</p>

      <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-end">
        {picker(t("from"), before, setBefore)}
        {picker(t("to"), after, setAfter)}
        <Button type="button" variant="outline" size="sm" onClick={compare} disabled={pending || before === after}>
          {t("compare")}
        </Button>
      </div>
      <p className="mt-1 text-[11px] text-soft-ink">{t("savedDraft")}</p>
      {diff ? (
        <div className="mt-4 rounded-lg border border-border bg-warm-paper p-3">
          <VersionDiffView diff={diff} />
        </div>
      ) : null}

      <ul className="mt-4 space-y-2">
        {versions.map((version) => (
          <li
            key={version.version}
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-warm-paper p-3"
          >
            <span className="text-xs text-foreground">
              <span className="font-medium">{t("version", { version: version.version })}</span>
              {version.live ? <span className="ml-2 text-soft-ink">{t("isLive")}</span> : null}
              <span className="block text-soft-ink">{date.format(new Date(version.publishedAt ?? version.createdAt))}</span>
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={pending}
              onClick={() => setRestoring(version.version)}
              aria-label={t("restoreVersion", { version: version.version })}
            >
              {t("restore")}
            </Button>
          </li>
        ))}
      </ul>

      <ConfirmDialog
        open={restoring !== null}
        onOpenChange={(open) => {
          if (!open) setRestoring(null);
        }}
        title={t("restoreTitle", { version: restoring ?? 0 })}
        description={t("restoreDescription")}
        confirmLabel={t("restore")}
        cancelLabel={t("cancel")}
        onConfirm={() => {
          if (restoring !== null) restore(restoring);
        }}
      />
    </section>
  );
}
