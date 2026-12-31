"use client";

import { useEffect, useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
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
import { Textarea } from "@/components/ui/textarea";
import {
  cancelFeedbackRequestAction,
  loadFeedbackRequestDialogAction,
  requestFeedbackAction,
} from "@/features/review/feedback-request-actions";
import { toast } from "@/lib/notification-island/toast";
import { useViewerTimeZone } from "@/lib/date-hydration";

type Reviewer = { userId: string; name: string };
type Pending = { id: string; userId: string; name: string; dueAt: string };

/** `YYYY-MM-DD` for a date `days` from today, in the viewer's calendar day. */
function inDays(days: number) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/**
 * Ask teammates for feedback on the application in focus. The people offered
 * can see the job and may give feedback; each gets an in-app notification and
 * finds the request in their review queue until they submit a scorecard.
 */
export function RequestFeedbackDialog({
  open,
  onOpenChange,
  applicationId,
  candidateName,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  applicationId: string;
  candidateName: string;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg">
        {open ? (
          <RequestForm
            applicationId={applicationId}
            candidateName={candidateName}
            onClose={() => onOpenChange(false)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function RequestForm({
  applicationId,
  candidateName,
  onClose,
}: {
  applicationId: string;
  candidateName: string;
  onClose: () => void;
}) {
  const viewerZone = useViewerTimeZone();
  const locale = useLocale();
  const t = useTranslations("features.candidates.requestFeedback");
  const router = useRouter();
  const id = useId();
  const [reviewers, setReviewers] = useState<Reviewer[] | null>(null);
  const [pendingRequests, setPendingRequests] = useState<Pending[]>([]);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [note, setNote] = useState("");
  const [dueDate, setDueDate] = useState(() => inDays(2));
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    let active = true;
    void loadFeedbackRequestDialogAction(applicationId).then((result) => {
      if (!active) return;
      if (result.success) {
        setReviewers(result.reviewers);
        setPendingRequests(result.pending);
      } else {
        setError(result.error);
      }
    });
    return () => {
      active = false;
    };
  }, [applicationId]);

  function toggle(userId: string) {
    setChosen((current) => {
      const next = new Set(current);
      if (next.has(userId)) next.delete(userId);
      else next.add(userId);
      return next;
    });
  }

  function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    startTransition(async () => {
      // Due at the end of the chosen day, in the viewer's time zone.
      const due = dueDate ? new Date(`${dueDate}T23:59:59`) : null;
      const result = await requestFeedbackAction({
        applicationId,
        reviewerIds: [...chosen],
        note: note.trim() || null,
        dueAt: due && !Number.isNaN(due.getTime()) ? due.toISOString() : null,
      });
      if (!result.success) {
        setError(result.error);
        return;
      }
      toast.success(t("sent", { count: result.requested }));
      router.refresh();
      onClose();
    });
  }

  function cancelRequest(requestId: string) {
    startTransition(async () => {
      const result = await cancelFeedbackRequestAction(requestId);
      if (!result.success) {
        setError(result.error);
        return;
      }
      setPendingRequests((current) => current.filter((entry) => entry.id !== requestId));
      router.refresh();
    });
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <DialogHeader>
        <DialogTitle>{t("title")}</DialogTitle>
        <DialogDescription>{t("description", { name: candidateName })}</DialogDescription>
      </DialogHeader>

      {pendingRequests.length > 0 ? (
        <div className="space-y-1.5">
          <p className="text-sm font-medium text-near-ink">{t("alreadyAsked")}</p>
          <ul className="divide-y divide-hairline rounded-[var(--radius-inner)] bg-card-inset">
            {pendingRequests.map((request) => (
              <li key={request.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                <span className="min-w-0 truncate">
                  {request.name}
                  <span className="ml-2 text-xs text-soft-ink">
                    {t("dueOn", { date: new Date(request.dueAt).toLocaleDateString(locale, { timeZone: viewerZone }) })}
                  </span>
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={pending}
                  onClick={() => cancelRequest(request.id)}
                >
                  {t("cancelRequest")}
                </Button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <fieldset className="space-y-1.5">
        <legend className="text-sm font-medium text-near-ink">{t("whoLabel")}</legend>
        {reviewers === null ? (
          <p className="text-sm text-soft-ink">{t("loading")}</p>
        ) : reviewers.length === 0 ? (
          <p className="text-sm text-soft-ink">{t("nobody")}</p>
        ) : (
          <ul className="max-h-52 divide-y divide-hairline overflow-y-auto rounded-[var(--radius-inner)] bg-card-inset">
            {reviewers.map((reviewer) => (
              <li key={reviewer.userId}>
                <label className="flex cursor-pointer items-center gap-3 px-3 py-2 text-sm">
                  <Checkbox
                    checked={chosen.has(reviewer.userId)}
                    onCheckedChange={() => toggle(reviewer.userId)}
                  />
                  <span className="min-w-0 truncate">{reviewer.name}</span>
                </label>
              </li>
            ))}
          </ul>
        )}
      </fieldset>

      <div className="space-y-1.5">
        <Label htmlFor={`${id}-note`}>{t("noteLabel")}</Label>
        <Textarea
          id={`${id}-note`}
          value={note}
          onChange={(event) => setNote(event.target.value)}
          maxLength={1000}
          rows={3}
          placeholder={t("notePlaceholder")}
        />
      </div>

      <div className="space-y-1.5 sm:max-w-48">
        <Label htmlFor={`${id}-due`}>{t("dueLabel")}</Label>
        <Input
          id={`${id}-due`}
          type="date"
          value={dueDate}
          min={inDays(0)}
          onChange={(event) => setDueDate(event.target.value)}
        />
      </div>

      {error ? <Callout tone="danger">{error}</Callout> : null}

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
          {t("cancel")}
        </Button>
        <Button type="submit" disabled={pending || chosen.size === 0}>
          {pending ? t("sending") : t("send", { count: chosen.size })}
        </Button>
      </DialogFooter>
    </form>
  );
}
