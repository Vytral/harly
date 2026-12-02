import { useTranslations } from "next-intl";

import { StatusPill, type StatusPillSize } from "@/components/ui/status-pill";
import { useApplicationStatusLabel } from "@/features/pipeline/use-labels";
import { isApplicationOutcome } from "@/lib/stage-visuals";
import { applicationTone, jobTone } from "@/lib/status-tone";

/**
 * Chip for an application's terminal outcome (hired, rejected, withdrawn).
 * An active application renders nothing, since its stage already says where
 * it is, unless `showActive` asks for the chip (the candidate page names the
 * state of the application next to the person).
 */
export function ApplicationStatusBadge({
  status,
  size,
  className,
  showActive = false,
}: {
  status: string;
  size?: StatusPillSize;
  className?: string;
  showActive?: boolean;
}) {
  const label = useApplicationStatusLabel();
  if (!isApplicationOutcome(status)) return null;
  const tone = status === "active" && showActive ? "success" : applicationTone(status);
  if (!tone) return null;
  return (
    <StatusPill tone={tone} size={size} className={className}>
      {label(status)}
    </StatusPill>
  );
}

const JOB_STATUS_LABEL_KEYS = { draft: "draft", open: "open", closed: "closed" } as const;

export function JobStatusBadge({
  status,
  size,
  className,
}: {
  status: string;
  size?: StatusPillSize;
  className?: string;
}) {
  const t = useTranslations("ui.statusBadge");
  const labelKey = JOB_STATUS_LABEL_KEYS[status as keyof typeof JOB_STATUS_LABEL_KEYS];
  return (
    <StatusPill tone={jobTone(status)} size={size} className={className}>
      {labelKey ? t(labelKey) : status}
    </StatusPill>
  );
}
