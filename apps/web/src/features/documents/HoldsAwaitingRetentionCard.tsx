"use client";

import { useState } from "react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";

import { formatDate } from "./DocumentShared";
import type { HoldAwaitingRetention } from "./legal-hold-awaiting";
import { LegalHoldLiftDialog } from "./LegalHoldLiftDialog";
import { useViewerTimeZone } from "@/lib/date-hydration";

export function HoldsAwaitingRetentionCard({ holds }: { holds: HoldAwaitingRetention[] }) {
  const viewerZone = useViewerTimeZone();
  const t = useTranslations("features.documents.holdsAwaiting");
  const locale = useLocale();
  const [selected, setSelected] = useState<HoldAwaitingRetention | null>(null);
  if (holds.length === 0) return null;
  return (
    <Card className="space-y-3 p-5">
      <div className="space-y-1">
        <h2 className="text-[15px] font-semibold">{t("title")}</h2>
        <p className="text-sm text-soft-ink">{t("description")}</p>
      </div>
      <ul className="space-y-2">
        {holds.map((hold) => (
          <li
            key={hold.holdId}
            className="flex flex-col gap-2 rounded-[var(--radius-inner)] bg-card-inset p-3 sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="min-w-0 text-[13px]">
              <Link className="break-words font-semibold underline underline-offset-2" href={`/dashboard/documents/${hold.documentId}`}>
                {hold.documentName}
              </Link>
              <p className="text-soft-ink">
                {t("released", {
                  date: formatDate(hold.releasedAt, locale, viewerZone),
                  name: hold.releasedByName ?? t("unknownPerson"),
                })}
              </p>
            </div>
            <Button size="sm" variant="outline" className="shrink-0" onClick={() => setSelected(hold)}>
              {t("review")}
            </Button>
          </li>
        ))}
      </ul>
      {selected ? (
        <LegalHoldLiftDialog
          key={selected.holdId}
          holdId={selected.holdId}
          holdReason={selected.reason}
          alreadyReleased
          onOpenChange={(open) => !open && setSelected(null)}
        />
      ) : null}
    </Card>
  );
}
