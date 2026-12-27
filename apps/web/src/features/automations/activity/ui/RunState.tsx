"use client";

import { useTranslations } from "next-intl";

import {
  CheckCircleIcon,
  ClockIcon,
  ProhibitIcon,
  WarningCircleIcon,
  XCircleIcon,
} from "@/components/ui/icons/phosphor";
import { StatusPill, type StatusPillTone } from "@/components/ui/status-pill";

import type { RunSubject } from "../types";

const STATES: Record<string, { key: string; tone: StatusPillTone; icon: typeof ClockIcon }> = {
  queued: { key: "queued", tone: "neutral", icon: ClockIcon },
  running: { key: "running", tone: "info", icon: ClockIcon },
  retrying: { key: "retrying", tone: "info", icon: ClockIcon },
  waiting: { key: "waiting", tone: "neutral", icon: ClockIcon },
  succeeded: { key: "succeeded", tone: "success", icon: CheckCircleIcon },
  completed_with_warnings: { key: "completedWithWarnings", tone: "warning", icon: CheckCircleIcon },
  failed: { key: "failed", tone: "danger", icon: XCircleIcon },
  dead_letter: { key: "deadLetter", tone: "danger", icon: XCircleIcon },
  uncertain: { key: "uncertain", tone: "danger", icon: WarningCircleIcon },
  cancelled: { key: "cancelled", tone: "neutral", icon: ProhibitIcon },
  stopped: { key: "stopped", tone: "neutral", icon: ProhibitIcon },
  skipped: { key: "skipped", tone: "neutral", icon: ProhibitIcon },
};

export function RunStateBadge({ state }: { state: string }) {
  const t = useTranslations("features.automations.runsTimeline");
  const shown = STATES[state];
  return (
    <StatusPill tone={shown?.tone ?? "neutral"} size="sm" icon={shown?.icon ?? ClockIcon}>
      {shown ? t(`statusBadges.${shown.key}`) : state}
    </StatusPill>
  );
}

/** Who a run is about, in one line. */
export function useSubjectText() {
  const t = useTranslations("features.automations.activity.subject");
  return (subject: RunSubject): string => {
    if (subject.kind !== "record") return t(subject.kind);
    return [subject.candidate?.name, subject.job?.title].filter(Boolean).join(" · ") || t("none");
  };
}
