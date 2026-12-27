"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";

import { ScheduleDialog, type SchedulePrefill } from "@/features/candidates/ScheduleDialog";
import { toast } from "@/lib/notification-island/toast";

import { scheduleContextAction } from "./dialog-actions";

type Loaded = Extract<Awaited<ReturnType<typeof scheduleContextAction>>, { ok: true }>["data"];

/**
 * The scheduling dialog from places that know only the application: a pipeline
 * row, the review session, an invitation. Mount it when asked for.
 */
export function ScheduleLauncher({
  applicationId,
  prefill,
  onClose,
  onScheduled,
  onUnavailable,
}: {
  applicationId: string;
  prefill?: SchedulePrefill;
  onClose: () => void;
  onScheduled?: () => void;
  /** Instead of the error message, e.g. to open the profile. */
  onUnavailable?: () => void;
}) {
  const t = useTranslations("features.scheduling.invitations");
  const [context, setContext] = useState<Loaded>();

  useEffect(() => {
    let live = true;
    const fail = (message: string) => {
      if (!live) return;
      if (onUnavailable) onUnavailable();
      else toast.error(message);
      onClose();
    };
    scheduleContextAction(applicationId).then(
      (result) => {
        if (!result.ok) fail(t(`errors.${result.error}`));
        else if (live) setContext(result.data);
      },
      () => fail(t("errors.failed")),
    );
    return () => {
      live = false;
    };
    // The callbacks are new on every render; the load happens once per application.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [applicationId]);

  return context ? (
    <ScheduleDialog
      {...context}
      prefill={prefill}
      open
      onOpenChange={(open) => !open && onClose()}
      onScheduled={onScheduled}
    />
  ) : null;
}
