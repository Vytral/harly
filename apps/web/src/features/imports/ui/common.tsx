"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SecretInput } from "@/components/ui/secret-input";
import { StatusPill, type StatusPillTone } from "@/components/ui/status-pill";

import type { ImportRunStatus, ImportSourceKey } from "../types";
import { sourceMeta } from "./sources";

export function useSourceName() {
  const t = useTranslations("features.importRuns");
  return (key: ImportSourceKey) => sourceMeta(key)?.name ?? t("sources.csv.name");
}

const TONES: Record<ImportRunStatus, StatusPillTone> = {
  draft: "neutral",
  connected: "neutral",
  mapping: "neutral",
  fetching: "info",
  ready: "accent",
  committing: "info",
  files: "info",
  completed: "success",
  completed_with_errors: "warning",
  paused: "warning",
  needs_auth: "warning",
  failed: "danger",
  cancelled: "neutral",
  undoing: "info",
  undone: "neutral",
};

export function RunStatus({ status }: { status: ImportRunStatus }) {
  const t = useTranslations("features.importRuns");
  return <StatusPill tone={TONES[status]}>{t(`status.${status}`)}</StatusPill>;
}

/** The fields a source needs, with the rule about what happens to them. */
export function useCredentials(source: ImportSourceKey) {
  const t = useTranslations("features.importRuns");
  const [values, setValues] = useState<Record<string, string>>({});
  const fields = sourceMeta(source)?.credentials ?? [];
  const complete = fields.every((field) => values[field.key]?.trim());
  return {
    values,
    complete,
    clear: () => setValues({}),
    // CSV and a source that no longer answers ask for nothing.
    fields: fields.length === 0 ? null : (
      <div className="space-y-3">
        {fields.map((field) => {
          const id = `import-${field.key}`;
          const Field = field.secret ? SecretInput : Input;
          return (
            <div key={field.key} className="space-y-1.5">
              <Label htmlFor={id}>{t(`credentials.${source}.${field.key}` as never)}</Label>
              <Field
                id={id}
                autoComplete="off"
                maxLength={2048}
                aria-describedby="import-credential-rule"
                value={values[field.key] ?? ""}
                onChange={(event: React.ChangeEvent<HTMLInputElement>) =>
                  setValues((current) => ({ ...current, [field.key]: event.target.value }))
                }
              />
            </div>
          );
        })}
        <p className="text-small text-soft-ink">{t(`credentials.${source}.help` as never)}</p>
        <p id="import-credential-rule" className="rounded-[var(--radius-inner)] bg-card-inset p-3 text-small text-near-ink">
          {t("credentials.rule")}
        </p>
      </div>
    ),
  };
}

export function Tiles({ items }: { items: { label: string; value: number }[] }) {
  return (
    <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {items.map((item) => (
        <div key={item.label} className="flex flex-col-reverse justify-end gap-0.5 rounded-[var(--radius-inner)] bg-card-inset p-3">
          <dt className="text-small text-soft-ink hyphens-auto">{item.label}</dt>
          <dd className="text-2xl font-semibold tabular-nums text-near-ink">
            <Count value={item.value} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function Count({ value }: { value: number }) {
  const t = useTranslations("features.importRuns");
  return <>{t("number", { value })}</>;
}
