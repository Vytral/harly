"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { LoadingState } from "@/components/ui/loading-state";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useSafeTransition } from "@/components/ui/use-safe-transition";
import { toast } from "@/lib/notification-island/toast";

import { publishCriteriaDraftAction } from "../rubric-actions";
import { publishReviewAction } from "./actions";
import { CriteriaDiffList } from "./parts";

type Review = Extract<Awaited<ReturnType<typeof publishReviewAction>>, { success: true }>["data"];

/** Mounted only while open, so every opening reads the draft again. */
export function PublishDialog({
  jobId,
  expectedUpdatedAt,
  publishCriteria,
  names,
  onClose,
  onPublished,
  onConflict,
}: {
  jobId: string;
  expectedUpdatedAt: string;
  publishCriteria: boolean;
  /** The draft's criteria, listed when this is the first version. */
  names: string[];
  onClose: () => void;
  onPublished: () => void;
  onConflict: () => void;
}) {
  const t = useTranslations("features.criteriaEditor.publish");
  const tLoading = useTranslations("features.criteriaEditor");
  const [review, setReview] = useState<Review | null>(null);
  const [note, setNote] = useState("");
  const [show, setShow] = useState(publishCriteria);
  const [error, setError] = useState<string | null>(null);
  const [pending, start, failure] = useSafeTransition();

  useEffect(() => {
    let current = true;
    publishReviewAction(jobId)
      .then((result) => {
        if (!current) return;
        if (result.success) setReview(result.data);
        else setError(result.error);
      })
      .catch(() => current && setError(t("loadFailed")));
    return () => {
      current = false;
    };
  }, [jobId, t]);

  function publish() {
    setError(null);
    start(async () => {
      const result = await publishCriteriaDraftAction({ jobId, expectedUpdatedAt, note, publishCriteria: show });
      if (result.success) {
        toast.success(t("done", { version: result.version }));
        onPublished();
      } else if (result.code === "conflict") {
        onConflict();
      } else {
        setError(result.error);
      }
    });
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent size="lg" className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>
        {review ? (
          <div className="space-y-4">
            {review.diff.fromVersion === null ? (
              // Nothing published to compare with: the derived criteria are not a version.
              <div className="text-[13px] text-near-ink">
                <p>{t("first")}</p>
                <ul className="mt-2 list-disc space-y-1 pl-5">
                  {names.map((name, index) => (
                    <li key={index} className="break-words">{name}</li>
                  ))}
                </ul>
              </div>
            ) : (
              <CriteriaDiffList diff={review.diff} />
            )}
            {review.diff.mustHaveChanged.length > 0 ? <Callout tone="warning">{t("mustHaveChanged")}</Callout> : null}
            <Callout tone="info" title={t("impactTitle")}>
              <p>
                {review.impact.scored === 0
                  ? t("noneScored")
                  : t("impact", {
                      outdated: review.impact.outdated,
                      active: review.impact.outdatedActive,
                      scored: review.impact.scored,
                    })}
              </p>
              <p>{t("noRerun")}</p>
            </Callout>
            <div className="space-y-1.5">
              <Label htmlFor="criteria-publish-note">{t("note")}</Label>
              <Textarea id="criteria-publish-note" value={note} maxLength={500} onChange={(event) => setNote(event.target.value)} />
            </div>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <Label htmlFor="criteria-publish-show">{t("showPublic")}</Label>
                <p id="criteria-publish-show-hint" className="text-[12.5px] text-soft-ink">{t("showPublicHint")}</p>
              </div>
              <Switch id="criteria-publish-show" checked={show} onCheckedChange={setShow} aria-describedby="criteria-publish-show-hint" />
            </div>
          </div>
        ) : error ? null : (
          <LoadingState shape="rows" count={3} label={tLoading("loading")} />
        )}
        {error || failure ? (
          <p role="alert" className="text-[13px] font-medium text-danger-rust">{error ?? failure?.message}</p>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={pending}>{t("cancel")}</Button>
          <Button type="button" onClick={publish} disabled={!review || pending}>{pending ? t("publishing") : t("confirm")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
