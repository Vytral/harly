"use client";

import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { RejectDialog } from "@/features/rejection-reasons/RejectDialog";
import type { RejectTarget } from "@/features/rejection-reasons/shared";
import { toast } from "@/lib/notification-island/toast";

import { changeJobStatusAction, listJobRejectTargetsAction } from "./actions";
import { getJobActionErrorKey } from "./action-errors";
import {
  MANUAL_JOB_CLOSED_REASONS,
  type JobClosedReason,
} from "./lifecycle-constants";

/**
 * Closing a job records why (filled, cancelled, on hold, other) and can hand the
 * candidates still in play to the rejection dialog, so nobody is left waiting on
 * a role that no longer exists.
 */
export function CloseJobDialog({
  open,
  onOpenChange,
  jobId,
  jobTitle,
  activeApplications,
  canReject,
  onClosed,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  jobId: string;
  jobTitle: string;
  activeApplications: number;
  canReject: boolean;
  onClosed?: () => void;
}) {
  const t = useTranslations("jobs.lifecycle.close");
  const tReasons = useTranslations("jobs.lifecycle.reasons");
  const tErrors = useTranslations("jobs.errors");
  const router = useRouter();
  const ids = useId();
  const [reason, setReason] = useState<JobClosedReason>("filled");
  const [rejectRemaining, setRejectRemaining] = useState(false);
  const [pending, startTransition] = useTransition();
  const [targets, setTargets] = useState<RejectTarget[] | null>(null);
  const offerReject = canReject && activeApplications > 0;

  function finish() {
    setTargets(null);
    onOpenChange(false);
    router.refresh();
    onClosed?.();
  }

  function submit() {
    startTransition(async () => {
      const result = await changeJobStatusAction({
        jobId,
        status: "closed",
        closedReason: reason,
      });
      if (!result.success) {
        const key = getJobActionErrorKey(result.code);
        toast.error(key ? tErrors(key) : t("error"));
        return;
      }
      toast.success(t("closed", { title: jobTitle }));
      if (!(offerReject && rejectRemaining)) {
        finish();
        return;
      }
      const list = await listJobRejectTargetsAction(jobId);
      if (!list.success || list.targets.length === 0) {
        finish();
        return;
      }
      if (list.total > list.targets.length) {
        toast.warning(t("truncated", { shown: list.targets.length, total: list.total }));
      }
      setTargets(list.targets);
    });
  }

  return (
    <>
      <Dialog
        open={open && targets === null}
        onOpenChange={(next) => {
          if (!pending) onOpenChange(next);
        }}
      >
        <DialogContent size="md" showCloseButton={!pending}>
          <DialogHeader>
            <DialogTitle>{t("title", { title: jobTitle })}</DialogTitle>
            <DialogDescription>{t("description")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor={`${ids}-reason`}>{t("reasonLabel")}</Label>
              <Select
                value={reason}
                onValueChange={(value) => setReason(value as JobClosedReason)}
                disabled={pending}
              >
                <SelectTrigger id={`${ids}-reason`} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  {MANUAL_JOB_CLOSED_REASONS.map((value) => (
                    <SelectItem key={value} value={value}>
                      {tReasons(value)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {offerReject ? (
              <div className="flex items-start gap-3 rounded-[var(--radius-inner)] border border-hairline p-3">
                <Checkbox
                  id={`${ids}-reject`}
                  checked={rejectRemaining}
                  onCheckedChange={(value) => setRejectRemaining(value === true)}
                  disabled={pending}
                />
                <Label htmlFor={`${ids}-reject`} className="block space-y-0.5 font-normal">
                  <span className="block font-medium text-near-ink">
                    {t("rejectRemaining", { count: activeApplications })}
                  </span>
                  <span className="block text-[12.5px] text-soft-ink">
                    {t("rejectRemainingHint")}
                  </span>
                </Label>
              </div>
            ) : activeApplications > 0 ? (
              <p className="text-[13px] text-soft-ink">
                {t("keepsCandidates", { count: activeApplications })}
              </p>
            ) : null}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>
              {t("cancel")}
            </Button>
            <Button onClick={submit} disabled={pending}>
              {pending ? (
                <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden />
              ) : null}
              {rejectRemaining && offerReject ? t("closeAndReject") : t("confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <RejectDialog
        open={targets !== null}
        targets={targets ?? []}
        onOpenChange={(next) => {
          if (!next) finish();
        }}
        onRejected={finish}
      />
    </>
  );
}
