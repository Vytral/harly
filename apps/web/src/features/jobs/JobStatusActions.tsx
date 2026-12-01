"use client";

import type { Job } from "@harly/db";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useTransition } from "react";
import { toast } from "@/lib/notification-island/toast";

import { changeJobStatusAction } from "./actions";
import { getJobActionErrorKey } from "./action-errors";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

/**
 * The job page's primary action while the job is not live: Publish a draft,
 * Reopen a closed job. Held (disabled, with the reason) while an approval
 * request is pending. Closing and unpublishing live in the job's ⋯ menu.
 */
export function JobPublishButton({
  job,
  canPublish,
  hasPendingApproval,
}: {
  job: Pick<Job, "id" | "status">;
  canPublish: boolean;
  hasPendingApproval: boolean;
}) {
  const t = useTranslations("jobs.status");
  const tErrors = useTranslations("jobs.errors");
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  if (!canPublish || job.status === "open") return null;

  function publish() {
    startTransition(async () => {
      const result = await changeJobStatusAction({ jobId: job.id, status: "open" });
      if (!result.success) {
        const key = getJobActionErrorKey(result.code);
        toast.error(key ? tErrors(key) : t("updateError"));
        return;
      }
      toast.success(t("updated", { status: t("open") }));
      router.refresh();
    });
  }

  const button = (
    <Button type="button" size="sm" disabled={isPending || hasPendingApproval} onClick={publish}>
      {job.status === "closed" ? t("reopen") : t("publish")}
    </Button>
  );
  if (!hasPendingApproval) return button;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span tabIndex={0} className="inline-flex rounded-[var(--radius-btn)] outline-none focus-visible:ring-2 focus-visible:ring-near-ink">
          {button}
          <span className="sr-only">{t("publishHeldForApproval")}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent>{t("publishHeldForApproval")}</TooltipContent>
    </Tooltip>
  );
}
