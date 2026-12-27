"use client";

import { useLocale, useTranslations } from "next-intl";

export type ZoneRow = { key: string; label: string; timeZone: string | null };

/**
 * One instant on everybody's clock. The offset is shown for that very instant,
 * so a change to or from daylight saving time is visible.
 */
export function TimeZones({ instant, rows }: { instant: string; rows: ZoneRow[] }) {
  const t = useTranslations("features.scheduling.dialog");
  const locale = useLocale();
  const format = (timeZone: string) =>
    new Intl.DateTimeFormat(locale, {
      timeZone,
      weekday: "short",
      day: "numeric",
      month: "short",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "shortOffset",
    }).format(new Date(instant));
  return (
    <dl className="space-y-1.5 text-sm">
      {rows.map((row) => (
        <div key={row.key} className="flex flex-wrap items-baseline justify-between gap-x-3">
          <dt className="min-w-0 text-soft-ink [overflow-wrap:anywhere]">{row.label}</dt>
          <dd className="min-w-0 text-right tabular-nums text-near-ink [overflow-wrap:anywhere]">
            {row.timeZone ? (
              <>
                {format(row.timeZone)}
                <span className="block text-xs text-soft-ink">{row.timeZone.replaceAll("_", " ")}</span>
              </>
            ) : (
              <span className="text-soft-ink">{t("zoneUnknown")}</span>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}
