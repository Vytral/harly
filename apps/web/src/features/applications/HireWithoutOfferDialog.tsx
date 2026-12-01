"use client";

import { useId, useState, useTransition } from "react";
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
import { Label } from "@/components/ui/label";
import { SubjectRow } from "@/components/ui/subject-row";
import { Textarea } from "@/components/ui/textarea";
import {
  MAX_HIRE_WITHOUT_OFFER_REASON_LENGTH,
  normalizeHireWithoutOfferReason,
} from "@/features/applications/next-steps";
import { bulkUpdateCandidateStatusAction } from "@/features/candidates/actions";
import { withKeyLock } from "@/lib/client-mutex";
import { toast } from "@/lib/notification-island/toast";

export type HireWithoutOfferTarget = {
  applicationId: string;
  candidateName: string;
  jobTitle?: string | null;
  /** For the subject row; optional. */
  avatarUrl?: string | null;
  stageName?: string | null;
};

/**
 * The explicit way to hire an application that has no accepted offer: the
 * reason is required and stored in the application history and the
 * `application.hired` event. Any member allowed to hire may use it; the server
 * applies the same rule (`offerRequired` without a reason).
 */
export function HireWithoutOfferDialog({
  open,
  onOpenChange,
  target,
  onHired,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  target: HireWithoutOfferTarget | null;
  /** After a successful hire (refresh, move on in the review queue). */
  onHired?: (result: { emailWarning?: string }) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md">
        {target ? (
          <HireWithoutOfferForm
            key={target.applicationId}
            target={target}
            onCancel={() => onOpenChange(false)}
            onDone={(result) => {
              onOpenChange(false);
              onHired?.(result);
            }}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function HireWithoutOfferForm({
  target,
  onCancel,
  onDone,
}: {
  target: HireWithoutOfferTarget;
  onCancel: () => void;
  onDone: (result: { emailWarning?: string }) => void;
}) {
  const t = useTranslations("features.applications.gating.hireDialog");
  const id = useId();
  const [reason, setReason] = useState("");
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function submit() {
    const normalized = normalizeHireWithoutOfferReason(reason);
    if (!normalized) {
      setMissing(true);
      return;
    }
    setError(null);
    startTransition(async () => {
      const result = await withKeyLock(`application:${target.applicationId}`, () =>
        bulkUpdateCandidateStatusAction({
          applicationIds: [target.applicationId],
          status: "hired",
          hire: { withoutOfferReason: normalized },
        }),
      );
      if (!result.success) {
        setError(result.error ?? t("failed"));
        return;
      }
      if (!result.emailWarning) toast.success(t("hired", { name: target.candidateName }));
      onDone({ emailWarning: result.emailWarning });
    });
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("title", { name: target.candidateName })}</DialogTitle>
        <DialogDescription>
          {target.jobTitle
            ? t("description", { job: target.jobTitle })
            : t("descriptionNoJob")}
        </DialogDescription>
      </DialogHeader>
      <SubjectRow
        name={target.candidateName}
        avatarUrl={target.avatarUrl}
        jobTitle={target.jobTitle}
        stageName={target.stageName}
      />
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-reason`}>{t("reasonLabel")}</Label>
        <Textarea
          id={`${id}-reason`}
          value={reason}
          onChange={(event) => {
            setReason(event.target.value);
            setMissing(false);
          }}
          maxLength={MAX_HIRE_WITHOUT_OFFER_REASON_LENGTH}
          rows={3}
          required
          disabled={isPending}
          aria-invalid={missing || undefined}
          aria-describedby={`${id}-help`}
        />
        <p
          id={`${id}-help`}
          className={missing ? "text-caption text-danger-ink" : "text-caption text-soft-ink"}
        >
          {missing ? t("reasonRequired") : t("reasonHelp")}
        </p>
      </div>
      {error ? <Callout tone="danger">{error}</Callout> : null}
      <DialogFooter>
        <Button variant="outline" onClick={onCancel} disabled={isPending}>
          {t("cancel")}
        </Button>
        <Button onClick={submit} disabled={isPending}>
          {isPending ? (
            <>
              <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden />
              {t("hiring")}
            </>
          ) : (
            t("confirm")
          )}
        </Button>
      </DialogFooter>
    </>
  );
}
