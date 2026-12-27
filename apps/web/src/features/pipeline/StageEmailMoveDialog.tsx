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
import { notifyChoice, type MovePreview } from "@/features/comms/move-report";
import { MoveDetails, MoveSummary, moveOutcome, RuleLink } from "@/features/comms/WhoWillBeTold";
import { getMovePreview } from "@/features/pipeline/actions";

/**
 * The confirmation of a manual move into a stage that suggests emailing the
 * candidate. It says who will be told, and offers what the workspace rule
 * allows: the choice starts on where stage emails are automatic, off where
 * someone has to ask, and is not offered where they are turned off.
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
  /** Applications being moved. */
  applicationIds: readonly string[];
  /** Set for a single candidate. */
  candidateName?: string;
  pending: boolean;
  /** Undefined leaves it to the rule in force when the move is saved. */
  onConfirm: (notifyCandidate: boolean | undefined) => void;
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
  onConfirm: (notifyCandidate: boolean | undefined) => void;
}) {
  const t = useTranslations("features.pipeline.stageEmailMove");
  const id = useId();
  const tPreview = useTranslations("features.comms.movePreview");
  const bulk = applicationIds.length > 1;
  const [checked, setChecked] = useState<boolean | null>(null);
  // Undefined while loading, null when it could not be worked out.
  const [preview, setPreview] = useState<MovePreview | null | undefined>(undefined);
  const [page, setPage] = useState(0);
  const selection = applicationIds.join(",");

  useEffect(() => {
    let current = true;
    if (!selection) return;
    void getMovePreview({
      workspaceId,
      applicationIds: selection.split(","),
      toStageId: stageId,
      page,
    })
      .catch(() => null)
      .then((result) => {
        if (current) setPreview(result);
      });
    return () => {
      current = false;
    };
  }, [workspaceId, selection, stageId, page]);

  const offered = preview ? preview.toldIfAsked > 0 : false;
  const notify = preview && offered ? moveOutcome(preview, checked).on : false;
  const automatic = preview ? preview.told > 0 : false;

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
      <div className="max-h-[55dvh] min-w-0 space-y-3 overflow-y-auto overscroll-contain">
        <div className="space-y-3 rounded-[var(--radius-inner)] bg-card-inset p-3">
          {preview === undefined ? (
            <p className="text-caption text-soft-ink" role="status">
              {tPreview("checking")}
            </p>
          ) : preview === null ? (
            <p className="text-caption text-soft-ink" role="status">
              {tPreview("failed")}
            </p>
          ) : offered ? (
            <div className="flex items-start gap-3">
              {bulk ? (
                <Checkbox
                  id={`${id}-notify`}
                  checked={notify}
                  onCheckedChange={(value) => setChecked(value === true)}
                  disabled={pending}
                  className="mt-0.5"
                />
              ) : (
                <Switch
                  id={`${id}-notify`}
                  checked={notify}
                  onCheckedChange={setChecked}
                  disabled={pending}
                  className="mt-0.5"
                />
              )}
              <div className="min-w-0 space-y-0.5">
                <Label htmlFor={`${id}-notify`}>{bulk ? t("emailMany") : t("emailOne")}</Label>
                <p className="text-caption text-soft-ink">
                  {automatic
                    ? tPreview("onByRule", { minutes: preview.minutes })
                    : bulk
                      ? t("hintMany")
                      : t("hintOne")}
                </p>
              </div>
            </div>
          ) : (
            <p className="text-sm text-near-ink">
              {preview.mode === "never" ? tPreview("off") : tPreview("nobody")}
              {preview.ruleHref ? (
                <>
                  {" "}
                  <RuleLink href={preview.ruleHref} />
                </>
              ) : null}
            </p>
          )}
          {preview ? <MoveSummary preview={preview} checked={checked} /> : null}
          {preview?.sample && offered ? (
            <dl className="space-y-1 text-caption text-soft-ink">
              <div className="flex flex-wrap gap-x-2">
                <dt className="font-medium text-near-ink">{t("templateLabel")}</dt>
                <dd className="min-w-0 break-words">
                  {preview.sample.templateName ?? t("builtInTemplate")}
                </dd>
              </div>
              <div className="flex flex-wrap gap-x-2">
                <dt className="font-medium text-near-ink">
                  {bulk ? t("subjectExampleLabel") : t("subjectLabel")}
                </dt>
                <dd className="min-w-0 break-words" lang={preview.sample.language}>
                  {preview.sample.subject}
                </dd>
              </div>
            </dl>
          ) : null}
        </div>
        {preview ? <MoveDetails preview={preview} checked={checked} onPage={setPage} /> : null}
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={onCancel} disabled={pending}>
          {t("cancel")}
        </Button>
        <Button
          onClick={() => onConfirm(notifyChoice(preview ?? null, checked))}
          disabled={pending}
        >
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
