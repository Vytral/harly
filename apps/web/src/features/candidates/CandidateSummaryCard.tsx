"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { IdCard } from "lucide-react";

import { Card, CardHeader } from "@/components/ui/card";
import { ShortDate } from "@/lib/date-hydration";

/**
 * Right-rail "Details": facts about the person, not the application (those
 * sit in the summary strip under the header): tags, when the record was
 * added, and referrals.
 */
export function CandidateSummaryCard({
  createdAt,
  tags,
  referral,
}: {
  createdAt: string;
  /** The tag editor. */
  tags: ReactNode;
  /** Refer action and the referral list. */
  referral?: ReactNode;
}) {
  const t = useTranslations("candidates.summaryCard");
  return (
    <Card className="gap-4">
      <CardHeader icon={IdCard} title={t("details")} />
      <dl className="space-y-3 px-5">
        <div className="space-y-1.5">
          <dt className="text-caption text-soft-ink">{t("tags")}</dt>
          <dd>{tags}</dd>
        </div>
        <div className="flex items-baseline justify-between gap-3">
          <dt className="text-caption text-soft-ink">{t("added")}</dt>
          <dd className="text-body text-near-ink tabular-nums">
            <ShortDate value={createdAt} />
          </dd>
        </div>
      </dl>
      {referral ? <div className="space-y-2 border-t border-hairline px-5 pt-4">{referral}</div> : null}
    </Card>
  );
}
