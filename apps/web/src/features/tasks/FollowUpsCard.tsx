"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { FollowUpDialog, type FollowUpTarget } from "@/features/candidates/FollowUpDialog";

import type { FollowUp } from "./follow-up";
import { useFollowUpDay } from "./use-follow-up-day";

/** The focused application's open follow-ups, on the candidate page. */
export function FollowUpsCard({
  followUps,
  name,
  target,
}: {
  followUps: FollowUp[];
  name: string;
  target: FollowUpTarget;
}) {
  const t = useTranslations("features.followUps");
  const formatDay = useFollowUpDay();
  const [open, setOpen] = useState(false);
  return (
    <Card className="gap-3 px-5 py-4">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-[15px] font-semibold text-near-ink">{t("section")}</h2>
        <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
          {t("change")}
        </Button>
      </div>
      <ul className="space-y-2">
        {followUps.map((followUp) => (
          <li key={followUp.id} className="rounded-[var(--radius-inner)] bg-card-inset px-3 py-2.5 text-[13px]">
            <p className="font-medium text-near-ink">
              {followUp.dueDate ? formatDay(followUp.dueDate) : t("noDate")} · {followUp.ownerName}
            </p>
            {followUp.wakeOnReply ? <p className="text-soft-ink">{t("wakes")}</p> : null}
            {followUp.note ? (
              <p className="whitespace-pre-wrap break-words text-soft-ink">{followUp.note}</p>
            ) : null}
          </li>
        ))}
      </ul>
      <FollowUpDialog open={open} onOpenChange={setOpen} name={name} target={target} />
    </Card>
  );
}
