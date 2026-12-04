"use client";

import type { Job } from "@harly/db";
import { Archive, FileEdit, Send } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { toast } from "@/lib/notification-island/toast";

import { changeJobStatusAction } from "./actions";
import { getJobActionErrorKey } from "./action-errors";
import { CloseJobDialog } from "./CloseJobDialog";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";

/**
 * Publish, unpublish, close and reopen for the job editor rail. Each button is
 * shown only when the viewer may use it; closing asks why, unpublishing asks to
 * confirm (it takes the job off the career page), and publishing is held while
 * an approval request is pending.
 */
export function JobStatusActions({
  job,
  canPublish,
  canEdit,
  canReject,
  hasPendingApproval,
  activeApplications,
}: {
  job: Job;
  canPublish: boolean;
  canEdit: boolean;
  canReject: boolean;
  hasPendingApproval: boolean;
  activeApplications: number;
}) {
  const t = useTranslations("jobs.status");
  const tReasons = useTranslations("jobs.lifecycle.reasons");
  const tErrors = useTranslations("jobs.errors");
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [closeOpen, setCloseOpen] = useState(false);
  const [unpublishOpen, setUnpublishOpen] = useState(false);

  function change(status: "draft" | "open") {
    startTransition(async () => {
      const result = await changeJobStatusAction({ jobId: job.id, status });
      if (!result.success) {
        const key = getJobActionErrorKey(result.code);
        toast.error(key ? tErrors(key) : t("updateError"));
        return;
      }
      toast.success(t("updated", { status: status === "open" ? t("open") : t("draft") }));
      router.refresh();
    });
  }

  const publishLabel = job.status === "closed" ? t("reopen") : t("publish");
  const showPublish = canPublish && job.status !== "open";

  return (
    <div className="flex flex-col gap-1.5">
      {showPublish ? (
        <>
          <Button
            type="button"
            size="sm"
            className="w-full justify-start"
            disabled={isPending || hasPendingApproval}
            onClick={() => change("open")}
          >
            <Send className="size-4" />
            {publishLabel}
          </Button>
          {hasPendingApproval ? (
            <p className="px-1 text-[12px] text-soft-ink">{t("publishHeldForApproval")}</p>
          ) : null}
        </>
      ) : null}
      {canEdit && job.status === "open" ? (
        <>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="w-full justify-start"
            disabled={isPending}
            onClick={() => setCloseOpen(true)}
          >
            <Archive className="size-4" />
            {t("close")}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="w-full justify-start"
            disabled={isPending}
            onClick={() => setUnpublishOpen(true)}
          >
            <FileEdit className="size-4" />
            {t("unpublish")}
          </Button>
        </>
      ) : null}
      {job.status === "closed" && job.closedReason ? (
        <p className="px-1 text-[12px] text-soft-ink">
          {t("closedBecause", { reason: tReasons(job.closedReason as never) })}
        </p>
      ) : null}

      <CloseJobDialog
        open={closeOpen}
        onOpenChange={setCloseOpen}
        jobId={job.id}
        jobTitle={job.title}
        activeApplications={activeApplications}
        canReject={canReject}
      />
      <ConfirmDialog
        open={unpublishOpen}
        onOpenChange={setUnpublishOpen}
        tone="warning"
        title={t("unpublishTitle", { title: job.title })}
        description={t("unpublishDescription")}
        confirmLabel={t("unpublishConfirm")}
        onConfirm={() => change("draft")}
      />
    </div>
  );
}
