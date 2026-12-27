"use client";

import { useEffect, useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { BulkResultReport, type BulkResult } from "@/components/ui/bulk-result-report";
import { Callout } from "@/components/ui/callout";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useReturnFocus } from "@/components/ui/return-focus";
import { Textarea } from "@/components/ui/textarea";

import { loadBulkFeedbackReviewersAction, requestFeedbackBulkAction } from "./actions";
import { MAX_BULK_FEEDBACK } from "./shared";

/** `YYYY-MM-DD` for a date `days` from today, in the viewer's calendar day. */
function inDays(days: number) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/**
 * Ask teammates about up to 50 applications at once, then say what happened to
 * each one. Open while `applicationIds` is set.
 */
export function BulkFeedbackDialog({
  applicationIds,
  onClose,
  onDone,
}: {
  applicationIds: string[] | null;
  onClose: () => void;
  onDone?: () => void;
}) {
  const focus = useReturnFocus();
  const [result, setResult] = useState<BulkResult | null>(null);
  const t = useTranslations("features.feedback.bulk");

  return (
    <>
      <Dialog open={applicationIds !== null && !result} onOpenChange={(open) => !open && onClose()}>
        <DialogContent
          size="lg"
          className="max-h-[90dvh] overflow-y-auto"
          onOpenAutoFocus={focus.remember}
          onCloseAutoFocus={focus.restore}
        >
          {applicationIds ? (
            <Form
              applicationIds={applicationIds}
              onClose={onClose}
              onResult={(next) => {
                setResult(next);
                onDone?.();
              }}
            />
          ) : null}
        </DialogContent>
      </Dialog>
      {result ? (
        <BulkResultReport
          open
          onOpenChange={(open) => {
            if (open) return;
            setResult(null);
            onClose();
          }}
          title={t("resultTitle", { done: result.counts.done, requested: result.requested })}
          result={result}
        />
      ) : null}
    </>
  );
}

function Form({
  applicationIds,
  onClose,
  onResult,
}: {
  applicationIds: string[];
  onClose: () => void;
  onResult: (result: BulkResult) => void;
}) {
  const t = useTranslations("features.feedback.bulk");
  const router = useRouter();
  const id = useId();
  const [requestKey] = useState(() => crypto.randomUUID());
  const [reviewers, setReviewers] = useState<{ userId: string; name: string }[] | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [note, setNote] = useState("");
  const [dueDate, setDueDate] = useState(() => inDays(2));
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const tooMany = applicationIds.length > MAX_BULK_FEEDBACK;
  const idsKey = applicationIds.join(",");

  useEffect(() => {
    if (tooMany || idsKey === "") return;
    let active = true;
    void loadBulkFeedbackReviewersAction(idsKey.split(",")).then((loaded) => {
      if (!active) return;
      if (loaded.success) setReviewers(loaded.reviewers);
      else setError(loaded.error);
    });
    return () => {
      active = false;
    };
  }, [idsKey, tooMany]);

  function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    startTransition(async () => {
      // Due at the end of the chosen day, in the viewer's time zone.
      const due = dueDate ? new Date(`${dueDate}T23:59:59`) : null;
      const sent = await requestFeedbackBulkAction({
        applicationIds,
        reviewerIds: [...chosen],
        note: note.trim() || null,
        dueAt: due && !Number.isNaN(due.getTime()) ? due.toISOString() : null,
        requestKey,
      });
      if (!sent.success) {
        setError(sent.error);
        return;
      }
      router.refresh();
      onResult(sent.result);
    });
  }

  return (
    <form onSubmit={submit} className="min-w-0 space-y-4">
      <DialogHeader>
        <DialogTitle className="pr-10 break-words">{t("title", { count: applicationIds.length })}</DialogTitle>
        <DialogDescription>{t("description")}</DialogDescription>
      </DialogHeader>

      {tooMany ? <Callout tone="warning">{t("tooMany", { max: MAX_BULK_FEEDBACK })}</Callout> : null}

      {tooMany ? null : (
        <fieldset className="space-y-1.5">
          <legend className="text-sm font-medium text-near-ink">{t("who")}</legend>
          {reviewers === null ? (
            <p role="status" className="text-sm text-soft-ink">{t("loading")}</p>
          ) : reviewers.length === 0 ? (
            <p className="text-sm text-soft-ink">{t("nobodyToAsk")}</p>
          ) : (
            <ul className="max-h-52 divide-y divide-hairline overflow-y-auto rounded-[var(--radius-inner)] bg-card-inset">
              {reviewers.map((reviewer) => (
                <li key={reviewer.userId}>
                  <label className="flex cursor-pointer items-center gap-3 px-3 py-2 text-sm">
                    <Checkbox
                      checked={chosen.has(reviewer.userId)}
                      onCheckedChange={() =>
                        setChosen((current) => {
                          const next = new Set(current);
                          if (next.has(reviewer.userId)) next.delete(reviewer.userId);
                          else next.add(reviewer.userId);
                          return next;
                        })
                      }
                    />
                    <span className="min-w-0 break-words">{reviewer.name}</span>
                  </label>
                </li>
              ))}
            </ul>
          )}
        </fieldset>
      )}

      <div className="space-y-1.5">
        <Label htmlFor={`${id}-note`}>{t("note")}</Label>
        <Textarea
          id={`${id}-note`}
          value={note}
          maxLength={1000}
          rows={3}
          placeholder={t("notePlaceholder")}
          onChange={(event) => setNote(event.target.value)}
        />
      </div>

      <div className="space-y-1.5 sm:max-w-48">
        <Label htmlFor={`${id}-due`}>{t("due")}</Label>
        <Input
          id={`${id}-due`}
          type="date"
          value={dueDate}
          min={inDays(0)}
          onChange={(event) => setDueDate(event.target.value)}
        />
      </div>

      {error ? <Callout tone="danger">{error}</Callout> : null}

      <DialogFooter className="sm:flex-wrap">
        <Button type="button" variant="outline" disabled={pending} onClick={onClose}>
          {t("cancel")}
        </Button>
        <Button type="submit" disabled={pending || tooMany || chosen.size === 0}>
          {pending ? <Loader2 aria-hidden className="size-4 animate-spin motion-reduce:animate-none" /> : null}
          {t("send")}
        </Button>
      </DialogFooter>
    </form>
  );
}
