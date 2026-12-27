"use client";

import { useEffect, useRef, useState } from "react";
import { useFormatter, useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Card, CardContent } from "@/components/ui/card";
import { useConfirm } from "@/components/ui/confirm-dialog";

import { previewImportUndoAction, undoImportRunAction } from "../actions";
import { UNDO_WINDOW_DAYS, type ImportRunView, type ImportUndoReview } from "../types";
import { Tiles } from "./common";
import { ItemList } from "./ResultsSection";

export function UndoSection({
  run,
  busy,
  perform,
}: {
  run: ImportRunView;
  busy: boolean;
  perform: (request: () => Promise<{ success: boolean; error?: string }>) => Promise<void>;
}) {
  const t = useTranslations("features.importRuns");
  const format = useFormatter();
  const confirm = useConfirm();
  const [review, setReview] = useState<ImportUndoReview | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const reviewRef = useRef<HTMLDivElement>(null);
  // The button that asked for the review is gone: the focus goes to the answer.
  useEffect(() => {
    if (review) reviewRef.current?.focus();
  }, [review]);

  if (run.counts.created + run.counts.linked === 0 || !run.finishedAt) return null;
  const until = new Date(new Date(run.finishedAt).getTime() + UNDO_WINDOW_DAYS * 86_400_000);
  const date = format.dateTime(until, { dateStyle: "long" });

  async function load() {
    setReviewing(true);
    await perform(async () => {
      const result = await previewImportUndoAction(run.id);
      if (result.success) setReview(result.preview);
      return result;
    });
    setReviewing(false);
  }

  async function undo(preview: ImportUndoReview) {
    const ok = await confirm({
      tone: "destructive",
      title: t("undo.confirmTitle"),
      description: t("undo.confirmBody"),
      consequences: [
        ...(preview.delete ? [{ tone: "destructive" as const, text: t("undo.willDelete", { count: preview.delete }) }] : []),
        ...(preview.unlink ? [{ tone: "warning" as const, text: t("undo.willUnlink", { count: preview.unlink }) }] : []),
        ...(preview.keep ? [{ text: t("undo.willKeep", { count: preview.keep }) }] : []),
      ],
      reversible: false,
      // Removing profiles is permanent: a second, deliberate step.
      ...(preview.delete ? { requireAck: t("undo.ack", { count: preview.delete }) } : {}),
      confirmLabel: t("undo.confirm"),
    });
    if (ok) {
      await perform(() => undoImportRunAction(run.id));
      setReview(null);
    }
  }

  return (
    <Card>
      <CardContent className="space-y-3">
        <h2 className="text-[15px] font-semibold text-near-ink">{t("undo.title")}</h2>
        {!run.can.undo ? (
          <p className="text-small text-soft-ink">{until < new Date() ? t("undo.expired") : t("undo.noPermission")}</p>
        ) : (
          <>
            <p className="text-small text-soft-ink">{t("undo.intro", { date })}</p>
            {!review ? (
              <Button type="button" variant="outline" disabled={busy} onClick={() => void load()}>
                {reviewing ? t("undo.reviewing") : t("undo.review")}
              </Button>
            ) : (
              <div
                ref={reviewRef}
                tabIndex={-1}
                className="space-y-3 outline-none"
                role="region"
                aria-label={t("undo.review")}
              >
                <Tiles
                  items={[
                    { label: t("undo.tiles.delete"), value: review.delete },
                    { label: t("undo.tiles.unlink"), value: review.unlink },
                    { label: t("undo.tiles.keep"), value: review.keep },
                  ]}
                />
                {review.keptBecause.length > 0 ? (
                  <>
                    <h3 className="text-small font-medium text-near-ink">{t("undo.why")}</h3>
                    <ul className="space-y-1 text-small text-soft-ink">
                      {review.keptBecause.map((reason) => (
                        <li key={reason.code}>
                          {t("undo.reasonCount", { reason: reason.message, count: reason.count })}
                        </li>
                      ))}
                    </ul>
                    <ItemList run={run} filters={["kept"]} />
                  </>
                ) : null}
                {review.delete + review.unlink === 0 ? (
                  <Callout tone="info">{t("undo.nothing")}</Callout>
                ) : (
                  <Button type="button" variant="destructive" disabled={busy} onClick={() => void undo(review)}>
                    {t("undo.confirm")}
                  </Button>
                )}
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
