"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useTransition } from "react";
import { Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useReturnFocus } from "@/components/ui/return-focus";
import { toast } from "@/lib/notification-island/toast";

import { duplicateJobAction } from "./actions";
import { getJobActionErrorKey } from "./action-errors";

const COPIED = ["posting", "stages", "form", "documents", "kits", "criteria"] as const;
const NOT_COPIED = ["people", "links", "history", "publication", "automations"] as const;

/** Says what a copy of the job takes along before making it. */
export function DuplicateJobDialog({
  open,
  onOpenChange,
  jobId,
  jobTitle,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  jobId: string;
  jobTitle: string;
}) {
  const t = useTranslations("jobs.duplicateDialog");
  const tActions = useTranslations("jobs.actions");
  const tErrors = useTranslations("jobs.errors");
  const router = useRouter();
  const focus = useReturnFocus();
  const [pending, startTransition] = useTransition();

  function duplicate() {
    startTransition(async () => {
      const result = await duplicateJobAction(jobId);
      if (!result.success || !result.jobId) {
        const errorKey = getJobActionErrorKey(result.code);
        toast.error(errorKey ? tErrors(errorKey) : tActions("duplicateError"));
        return;
      }
      toast.success(tActions("duplicated"));
      onOpenChange(false);
      // The copy is a draft: open it in the editor to adjust it.
      router.push(`/dashboard/jobs/${result.jobId}/edit`);
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto"
        onClick={(event) => event.stopPropagation()}
        onOpenAutoFocus={focus.remember}
        onCloseAutoFocus={focus.restore}
      >
        <DialogHeader>
          <DialogTitle className="pr-10 break-words">{t("title", { title: jobTitle })}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>
        {(
          [
            ["copied", COPIED],
            ["notCopied", NOT_COPIED],
          ] as const
        ).map(([group, items]) => (
          <section key={group} className="space-y-1.5 text-sm">
            <h3 className="font-medium text-near-ink">{t(`${group}Title`)}</h3>
            <ul className="list-disc space-y-1 pl-5 break-words text-soft-ink">
              {items.map((item) => (
                <li key={item}>{t(`${group}.${item}` as "copied.posting")}</li>
              ))}
            </ul>
          </section>
        ))}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={pending} onClick={() => onOpenChange(false)}>
            {t("cancel")}
          </Button>
          <Button type="button" disabled={pending} onClick={duplicate}>
            {pending ? <Loader2 aria-hidden className="size-4 animate-spin motion-reduce:animate-none" /> : null}
            {t("confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
