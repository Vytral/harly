"use client";

import { useLocale, useTranslations } from "next-intl";

import { Card } from "@/components/ui/card";

import { formatDate } from "./DocumentShared";
import type { RemovedDocumentHold } from "./legal-hold-awaiting";
import { useViewerTimeZone } from "@/lib/date-hydration";

export function RemovedDocumentHoldsCard({ holds }: { holds: RemovedDocumentHold[] }) {
  const viewerZone = useViewerTimeZone();
  const t = useTranslations("features.documents.removedHolds");
  const locale = useLocale();
  if (holds.length === 0) return null;
  const who = (name: string | null) => name ?? t("unknownPerson");
  return (
    <Card className="p-5">
      <details>
        <summary className="cursor-pointer text-[15px] font-semibold">
          {t("title", { count: holds.length })}
        </summary>
        <p className="mt-2 text-sm text-soft-ink">{t("description")}</p>
        <ul className="mt-3 space-y-2">
          {holds.map((hold) => (
            <li key={hold.holdId} className="space-y-1 break-words rounded-[var(--radius-inner)] bg-card-inset p-3 text-[13px] text-soft-ink">
              <p className="text-near-ink">{hold.reason}</p>
              {hold.reference ? <p>{t("reference", { reference: hold.reference })}</p> : null}
              <p>{t("placed", { name: who(hold.placedByName), date: formatDate(hold.placedAt, locale, viewerZone) })}</p>
              <p>{t("released", { name: who(hold.releasedByName), date: formatDate(hold.releasedAt, locale, viewerZone) })}</p>
              {hold.releaseReason ? <p>{t("releaseReason", { reason: hold.releaseReason })}</p> : null}
            </li>
          ))}
        </ul>
      </details>
    </Card>
  );
}
