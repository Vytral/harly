"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import type { Route } from "next";
import { Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { RejectDialog } from "@/features/rejection-reasons/RejectDialog";
import type { RejectTarget } from "@/features/rejection-reasons/shared";
import { toast } from "@/lib/notification-island/toast";

import { listJobRejectTargetsAction, trashJobAction } from "./actions";
import { getJobActionErrorKey } from "./action-errors";
import { jobTrashImpactIsEmpty, type JobTrashImpact } from "./lifecycle-constants";

/**
 * Shown when a job still has candidates, interviews or offers alive. Trashing
 * would strand them (visible to the candidate, unreachable for the recruiter),
 * so the dialog lists what is left, lets the recruiter reject the remaining
 * candidates in one step, and trashes the job once nothing is active.
 */
export function TrashJobDialog({
  open,
  onOpenChange,
  jobId,
  jobTitle,
  impact: initialImpact,
  canReject,
  onTrashed,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  jobId: string;
  jobTitle: string;
  impact: JobTrashImpact;
  canReject: boolean;
  /** Called once the job is in the trash. */
  onTrashed: () => void;
}) {
  const t = useTranslations("jobs.lifecycle.trash");
  const tErrors = useTranslations("jobs.errors");
  const [impact, setImpact] = useState(initialImpact);
  const [targets, setTargets] = useState<RejectTarget[] | null>(null);
  const [pending, startTransition] = useTransition();

  function tryTrash() {
    startTransition(async () => {
      const result = await trashJobAction(jobId);
      if (result.success) {
        onOpenChange(false);
        onTrashed();
        return;
      }
      if (result.impact) setImpact(result.impact);
      const key = getJobActionErrorKey(result.code);
      toast.error(key ? tErrors(key) : t("error"));
    });
  }

  function loadTargets() {
    startTransition(async () => {
      const list = await listJobRejectTargetsAction(jobId);
      if (!list.success || list.targets.length === 0) {
        tryTrash();
        return;
      }
      setTargets(list.targets);
    });
  }

  const resolved = jobTrashImpactIsEmpty(impact);
  const needsOtherWork = impact.scheduledInterviews > 0 || impact.openOffers > 0;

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
          <ul className="space-y-1.5 rounded-[var(--radius-inner)] bg-card-inset p-3 text-[13.5px] text-near-ink">
            <li>{t("activeApplications", { count: impact.activeApplications })}</li>
            <li>{t("scheduledInterviews", { count: impact.scheduledInterviews })}</li>
            <li>{t("openOffers", { count: impact.openOffers })}</li>
          </ul>
          {needsOtherWork ? (
            <Callout tone="warning">
              {t("resolveFirst")}{" "}
              <Link
                href={`/dashboard/pipeline?jobId=${jobId}` as Route}
                className="font-medium underline underline-offset-2"
              >
                {t("openPipeline")}
              </Link>
            </Callout>
          ) : null}
          <DialogFooter>
            <Button variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>
              {t("cancel")}
            </Button>
            {resolved ? (
              <Button variant="destructive" onClick={tryTrash} disabled={pending}>
                {pending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
                {t("moveToTrash")}
              </Button>
            ) : canReject && impact.activeApplications > 0 ? (
              <Button variant="destructive" onClick={loadTargets} disabled={pending}>
                {pending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
                {t("rejectRemaining", { count: impact.activeApplications })}
              </Button>
            ) : null}
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <RejectDialog
        open={targets !== null}
        targets={targets ?? []}
        onOpenChange={(next) => {
          if (!next) setTargets(null);
        }}
        onRejected={() => {
          setTargets(null);
          tryTrash();
        }}
      />
    </>
  );
}
