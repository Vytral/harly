"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { RotateCcw, Trash2 } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "@/lib/notification-island/toast";

import {
  confirmRemovedByHandAction,
  permanentlyDeleteCandidateAction,
  restoreCandidateAction,
} from "./actions";
import type { TrashedCandidateItem } from "./data";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useViewerTimeZone } from "@/lib/date-hydration";

export function TrashCandidateActions({
  candidateId,
  candidateName,
}: {
  candidateId: string;
  candidateName: string;
}) {
  const t = useTranslations("features.candidates.trashCandidateActions");
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [confirmOpen, setConfirmOpen] = useState(false);

  function restore() {
    startTransition(async () => {
      const result = await restoreCandidateAction(candidateId);
      if (result.success) {
        toast.success(t("restored"));
        router.refresh();
      } else {
        toast.error(result.error ?? t("restoreError"));
      }
    });
  }

  async function deleteForever() {
    const result = await permanentlyDeleteCandidateAction(candidateId);
    if (result.success) {
      toast.success(t("deleted"));
      router.refresh();
    } else {
      toast.error(result.error ?? t("deleteError"));
      router.refresh();
      // Keep the dialog open so the user can read the error and retry.
      throw new Error(result.error);
    }
  }

  return (
    <div className="flex items-center justify-end gap-2">
      <Button
        variant="outline"
        size="sm"
        onClick={restore}
        disabled={isPending}
      >
        <RotateCcw className="size-4" />
        {t("restore")}
      </Button>
      <Button
        variant="ghost"
        size="icon"
        className="size-8 text-muted-foreground hover:text-destructive"
        onClick={() => setConfirmOpen(true)}
        disabled={isPending}
        aria-label={t("deletePermanently")}
      >
        <Trash2 className="size-4" />
      </Button>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        tone="destructive"
        title={t("confirmTitle")}
        description={t("confirmDescription", { name: candidateName })}
        confirmLabel={t("deletePermanently")}
        onConfirm={deleteForever}
      />
    </div>
  );
}

/** A permanent deletion that did not finish: why, what is left elsewhere, and what to do. */
export function TrashDeletionStatus({
  candidateId,
  deletion,
}: {
  candidateId: string;
  deletion: NonNullable<TrashedCandidateItem["deletion"]>;
}) {
  const viewerZone = useViewerTimeZone();
  const t = useTranslations("features.candidates.trashCandidateActions");
  const locale = useLocale();
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const byHand = deletion.remaining.filter((item) => !item.connected);
  const when = new Intl.DateTimeFormat(locale, { timeZone: viewerZone, dateStyle: "medium", timeStyle: "short" });
  const line = (item: (typeof byHand)[number]) =>
    `${t(`providers.${item.provider}`)} · ${when.format(new Date(item.scheduledAt))}`;

  function tryAgain() {
    startTransition(async () => {
      const result = await permanentlyDeleteCandidateAction(candidateId);
      if (result.success) toast.success(t("deleted"));
      else toast.error(result.error ?? t("deleteError"));
      router.refresh();
    });
  }

  async function confirmRemoved() {
    const result = await confirmRemovedByHandAction(
      candidateId,
      byHand.map(({ interviewId, provider }) => ({ interviewId, provider })),
    );
    router.refresh();
    if (result.success) toast.success(t("removalRecorded"));
    else {
      toast.error(result.error ?? t("deleteError"));
      throw new Error(result.error);
    }
  }

  return (
    <div className="space-y-2 px-5 pb-3 text-small text-soft-ink">
      <p role="status">
        {t(`state.${deletion.state}`)}
        {deletion.reason ? ` ${deletion.reason}` : ""}
      </p>
      {deletion.remaining.length > 0 ? (
        <div className="space-y-1">
          <p>{t("remaining")}</p>
          <ul className="list-disc pl-5 tabular-nums">
            {deletion.remaining.map((item) => (
              // The server's and the browser's ICU may space times differently.
              <li key={`${item.interviewId}-${item.provider}`} suppressHydrationWarning>
                {line(item)}
                {item.connected ? ` (${t("stillConnected")})` : ""}
              </li>
            ))}
          </ul>
          {byHand.length < deletion.remaining.length ? <p>{t("connectedHint")}</p> : null}
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {deletion.state === "blocked" ? null : (
          <Button variant="outline" size="sm" onClick={tryAgain} disabled={isPending}>
            {t("tryAgain")}
          </Button>
        )}
        {byHand.length > 0 ? (
          <Button variant="outline" size="sm" onClick={() => setConfirmOpen(true)} disabled={isPending}>
            {t("removedByHand")}
          </Button>
        ) : null}
      </div>
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        tone="warning"
        title={t("removedTitle")}
        description={t("removedDescription")}
        consequences={byHand.map((item) => ({ text: line(item) }))}
        confirmLabel={t("removedByHand")}
        onConfirm={confirmRemoved}
      />
    </div>
  );
}
