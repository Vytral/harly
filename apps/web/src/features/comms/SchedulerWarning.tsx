"use client";

import { useTranslations } from "next-intl";

import { Callout } from "@/components/ui/callout";

/** Why batches and digests are late or not offered. */
export function SchedulerWarning({
  delivery,
}: {
  delivery: { scheduled: boolean; everScheduled: boolean };
}) {
  const t = useTranslations("features.comms.preferences.scheduler");
  if (delivery.scheduled) return null;
  return (
    <Callout tone="warning" title={t(delivery.everScheduled ? "stoppedTitle" : "neverTitle")}>
      {t(delivery.everScheduled ? "stoppedBody" : "neverBody")}
    </Callout>
  );
}
