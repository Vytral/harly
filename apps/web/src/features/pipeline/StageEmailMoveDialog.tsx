"use client";

import { useEffect, useId, useState } from "react";
import { Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { getStageUpdateEmailPreview } from "@/features/pipeline/actions";
import type { StageUpdatePreview } from "@/features/pipeline/stage-notify";

/**
 * The confirmation of a manual move into a stage that suggests emailing the
 * candidate. Nothing is sent unless the recruiter turns the choice on: it
 * starts off, and states which template and subject would go out.
 */
export function StageEmailMoveDialog({
  open,
  onOpenChange,
  workspaceId,
  stageId,
  stageName,
  applicationIds,
  candidateName,
  pending,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceId: string;
  stageId: string;
  /** The stage as the recruiter sees it. */
  stageName: string;
  /** Applications being moved; the first one is used to preview the subject. */
  applicationIds: readonly string[];
  /** Set for a single candidate. */
  candidateName?: string;
  pending: boolean;
  onConfirm: (notifyCandidate: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => (pending ? undefined : onOpenChange(next))}>
      <DialogContent size="md">
        {open ? (
          <StageEmailMoveForm
            workspaceId={workspaceId}
            stageId={stageId}
            stageName={stageName}
            applicationIds={applicationIds}
            candidateName={candidateName}
            pending={pending}
            onCancel={() => onOpenChange(false)}
            onConfirm={onConfirm}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function StageEmailMoveForm({
  workspaceId,
  stageId,
  stageName,
  applicationIds,
  candidateName,
  pending,
  onCancel,
  onConfirm,
}: {
  workspaceId: string;
  stageId: string;
  stageName: string;
  applicationIds: readonly string[];
  candidateName?: string;
  pending: boolean;
  onCancel: () => void;
  onConfirm: (notifyCandidate: boolean) => void;
}) {
  const t = useTranslations("features.pipeline.stageEmailMove");
  const id = useId();
  const bulk = applicationIds.length > 1;
  const [notify, setNotify] = useState(false);
  const [preview, setPreview] = useState<StageUpdatePreview | null>(null);
  const firstApplicationId = applicationIds[0];

  useEffect(() => {
    let current = true;
    if (!firstApplicationId) return;
    void getStageUpdateEmailPreview({
      workspaceId,
      applicationId: firstApplicationId,
      stageId,
    }).then((result) => {
      if (current) setPreview(result);
    });
    return () => {
      current = false;
    };
  }, [workspaceId, firstApplicationId, stageId]);

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("title", { stage: stageName })}</DialogTitle>
        <DialogDescription>
          {bulk
            ? t("descriptionMany", { count: applicationIds.length, stage: stageName })
            : t("descriptionOne", { name: candidateName ?? "", stage: stageName })}
        </DialogDescription>
      </DialogHeader>
      <div className="space-y-3 rounded-[var(--radius-inner)] bg-card-inset p-3">
        <div className="flex items-start gap-3">
          {bulk ? (
            <Checkbox
              id={`${id}-notify`}
              checked={notify}
              onCheckedChange={(value) => setNotify(value === true)}
              disabled={pending}
              className="mt-0.5"
            />
          ) : (
            <Switch
              id={`${id}-notify`}
              checked={notify}
              onCheckedChange={setNotify}
              disabled={pending}
              className="mt-0.5"
            />
          )}
          <div className="min-w-0 space-y-0.5">
            <Label htmlFor={`${id}-notify`}>
              {bulk ? t("emailMany") : t("emailOne")}
            </Label>
            <p className="text-caption text-soft-ink">
              {bulk ? t("hintMany") : t("hintOne")}
            </p>
          </div>
        </div>
        {preview ? (
          <dl className="space-y-1 text-caption text-soft-ink">
            <div className="flex gap-2">
              <dt className="shrink-0 font-medium text-near-ink">{t("templateLabel")}</dt>
              <dd className="min-w-0">{preview.templateName ?? t("builtInTemplate")}</dd>
            </div>
            <div className="flex gap-2">
              <dt className="shrink-0 font-medium text-near-ink">
                {bulk ? t("subjectExampleLabel") : t("subjectLabel")}
              </dt>
              <dd className="min-w-0 break-words">{preview.subject}</dd>
            </div>
          </dl>
        ) : null}
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={onCancel} disabled={pending}>
          {t("cancel")}
        </Button>
        <Button onClick={() => onConfirm(notify)} disabled={pending}>
          {pending ? (
            <>
              <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden />
              {t("moving")}
            </>
          ) : notify ? (
            t("confirmAndEmail")
          ) : (
            t("confirm")
          )}
        </Button>
      </DialogFooter>
    </>
  );
}
