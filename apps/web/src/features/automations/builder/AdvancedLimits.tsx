"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";

import { getAutomationCeilingsAction } from "../actions";
import type { WorkflowDraft } from "./WorkflowBuilder";

const FIELDS = [
  { key: "maxRunsPerMinute", min: 1, max: 10_000, ceiling: "runs" },
  { key: "maxExternalActionsPerMinute", min: 1, max: 10_000, ceiling: "external" },
  { key: "circuitBreakerThreshold", min: 1, max: 100 },
  { key: "circuitBreakerCooldownSeconds", min: 30, max: 86_400 },
] as const;

export type LimitKey = (typeof FIELDS)[number]["key"];

/**
 * The limits of one automation, with the workspace's ceiling beside the ones it
 * caps. Loosening one takes the automation back to draft until it is reviewed
 * again, which the note says before anybody does it.
 */
export function AdvancedLimits({
  draft,
  published,
  onChange,
}: {
  draft: WorkflowDraft;
  published: boolean;
  onChange: (key: LimitKey, value: number) => void;
}) {
  const t = useTranslations("features.automations.AdvancedLimits");
  const [ceilings, setCeilings] = useState<{ runs: number; external: number } | null>(null);

  return (
    <details
      className="border-b border-hairline px-4 py-2 text-sm text-near-ink"
      onToggle={(event) => {
        if (!event.currentTarget.open || ceilings) return;
        void getAutomationCeilingsAction().then((result) => {
          if (result.ok && result.ceilings) setCeilings(result.ceilings);
        });
      }}
    >
      <summary className="cursor-pointer rounded text-soft-ink outline-none focus-visible:ring-2 focus-visible:ring-near-ink">
        {t("title")}
      </summary>
      <div className="mt-2 grid max-h-[40vh] gap-3 overflow-y-auto sm:grid-cols-2 lg:grid-cols-4">
        {FIELDS.map((field) => (
          <label key={field.key} className="block space-y-1">
            <span className="block">{t(field.key)}</span>
            <input
              type="number"
              inputMode="numeric"
              min={field.min}
              max={field.max}
              key={draft[field.key]}
              defaultValue={draft[field.key]}
              onBlur={(event) => {
                const value = Number(event.target.value);
                if (!Number.isInteger(value) || value < field.min || value > field.max) {
                  event.target.value = String(draft[field.key]);
                } else if (value !== draft[field.key]) {
                  onChange(field.key, value);
                }
              }}
              className="w-full rounded-[var(--radius-btn)] border border-hairline bg-pure-snow px-3 py-1.5 text-near-ink outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
            />
            {"ceiling" in field && ceilings ? (
              <span className="block text-xs text-soft-ink">{t("ceiling", { value: ceilings[field.ceiling] })}</span>
            ) : null}
          </label>
        ))}
      </div>
      {published ? <p className="mt-2 text-xs text-soft-ink">{t("loosening")}</p> : null}
    </details>
  );
}
