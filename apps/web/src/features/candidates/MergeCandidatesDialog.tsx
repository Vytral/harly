"use client";

import { useEffect, useState, useTransition } from "react";
import type { Route } from "next";
import { useRouter } from "next/navigation";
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
import {
  mergeCandidatesAction,
  previewCandidateMergeAction,
} from "@/features/candidates/merge-actions";
import type { MergeFieldKey, MergeSide } from "@/features/candidates/merge-fields";
import type { MergePreview } from "@/features/candidates/merge";
import { toast } from "@/lib/notification-island/toast";

const MOVE_KEYS = [
  "applications",
  "offers",
  "interviews",
  "scorecards",
  "notes",
  "files",
  "messages",
  "mailThreads",
  "tags",
  "tasks",
  "consentRecords",
  "privacyRequests",
  "portal",
  "poolEntries",
  "referrals",
  "documents",
] as const;

type Candidate = { candidateId: string; fullName: string };

/**
 * Merge a duplicate into a candidate: preview of what moves, a choice for every
 * profile field where the two disagree, and the reasons a merge is refused.
 * The profile you are on is kept; "Keep the other one instead" swaps the roles.
 */
export function MergeCandidatesDialog({
  open,
  onOpenChange,
  current,
  other,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The profile being viewed. */
  current: Candidate;
  /** The suspected duplicate. */
  other: Candidate;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg">
        {open ? (
          <MergeForm current={current} other={other} onClose={() => onOpenChange(false)} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function MergeForm({
  current,
  other,
  onClose,
}: {
  current: Candidate;
  other: Candidate;
  onClose: () => void;
}) {
  const [swapped, setSwapped] = useState(false);
  const survivor = swapped ? other : current;
  const duplicate = swapped ? current : other;
  // Re-mounted when the roles swap, so every preview starts from fresh state.
  return (
    <MergeBody
      key={`${survivor.candidateId}:${duplicate.candidateId}`}
      survivor={survivor}
      duplicate={duplicate}
      swapTarget={swapped ? current : other}
      onSwap={() => setSwapped((value) => !value)}
      onClose={onClose}
    />
  );
}

function MergeBody({
  survivor,
  duplicate,
  swapTarget,
  onSwap,
  onClose,
}: {
  survivor: Candidate;
  duplicate: Candidate;
  swapTarget: Candidate;
  onSwap: () => void;
  onClose: () => void;
}) {
  const t = useTranslations("features.candidates.merge");
  const fields = useTranslations("features.candidates.merge.fields");
  const router = useRouter();
  const [loaded, setLoaded] = useState<{
    preview: MergePreview;
    blockers: string[];
  } | null>(null);
  const [choices, setChoices] = useState<Partial<Record<MergeFieldKey, MergeSide>>>({});
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    let active = true;
    void previewCandidateMergeAction({
      survivorId: survivor.candidateId,
      duplicateId: duplicate.candidateId,
    }).then((result) => {
      if (!active) return;
      if (result.success) setLoaded({ preview: result.preview, blockers: result.blockerMessages });
      else setError(result.error);
    });
    return () => {
      active = false;
    };
  }, [survivor.candidateId, duplicate.candidateId]);

  function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    startTransition(async () => {
      const result = await mergeCandidatesAction({
        survivorId: survivor.candidateId,
        duplicateId: duplicate.candidateId,
        fieldChoices: choices,
      });
      if (!result.success) {
        setError(result.error);
        return;
      }
      toast.success(t("merged", { name: survivor.fullName }));
      onClose();
      router.push(`/dashboard/candidates/${result.survivorId}` as Route);
      router.refresh();
    });
  }

  const preview = loaded?.preview ?? null;
  const moves = preview ? MOVE_KEYS.filter((key) => preview.moves[key] > 0) : [];
  const blocked = (loaded?.blockers.length ?? 0) > 0;

  return (
    <form onSubmit={submit} className="space-y-4">
      <DialogHeader>
        <DialogTitle>{t("title")}</DialogTitle>
        <DialogDescription>
          {t("description", { keep: survivor.fullName, merge: duplicate.fullName })}
        </DialogDescription>
      </DialogHeader>

      <Button type="button" variant="ghost" size="sm" onClick={onSwap} disabled={pending}>
        {t("swap", { name: swapTarget.fullName })}
      </Button>

      {preview === null && !error ? <p className="text-sm text-soft-ink">{t("loading")}</p> : null}

      {loaded && loaded.blockers.length > 0 ? (
        <Callout tone="danger">
          <ul className="list-disc space-y-1 pl-4">
            {loaded.blockers.map((message) => (
              <li key={message}>{message}</li>
            ))}
          </ul>
        </Callout>
      ) : null}

      {preview ? (
        <>
          <section className="space-y-1.5">
            <h3 className="text-sm font-medium text-near-ink">{t("movesTitle", { name: duplicate.fullName })}</h3>
            {moves.length === 0 ? (
              <p className="text-sm text-soft-ink">{t("nothingToMove")}</p>
            ) : (
              <ul className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
                {moves.map((key) => (
                  <li key={key} className="flex justify-between gap-3">
                    <span className="text-soft-ink">{t(`moves.${key}`)}</span>
                    <span className="tabular-nums text-near-ink">{preview.moves[key]}</span>
                  </li>
                ))}
              </ul>
            )}
            {preview.duplicate.applications.length > 0 ? (
              <ul className="mt-2 space-y-0.5 text-xs text-soft-ink">
                {preview.duplicate.applications.map((application) => (
                  <li key={application.id}>
                    {application.jobTitle} ({application.status})
                  </li>
                ))}
              </ul>
            ) : null}
          </section>

          {preview.conflicts.length > 0 ? (
            <section className="space-y-2">
              <h3 className="text-sm font-medium text-near-ink">{t("conflictsTitle")}</h3>
              <ul className="space-y-2">
                {preview.conflicts.map((conflict) => {
                  const choice = choices[conflict.key] ?? "keep";
                  const name = `merge-field-${conflict.key}`;
                  return (
                    <li key={conflict.key} className="rounded-[var(--radius-inner)] bg-card-inset p-3">
                      <fieldset>
                        <legend className="text-xs font-medium text-soft-ink">{fields(conflict.key)}</legend>
                        {(
                          [
                            ["keep", conflict.keep],
                            ["merge", conflict.merge],
                          ] as const
                        ).map(([side, value]) => (
                          <label key={side} className="mt-1 flex cursor-pointer items-start gap-2 text-sm">
                            <input
                              type="radio"
                              name={name}
                              checked={choice === side}
                              onChange={() => setChoices((current) => ({ ...current, [conflict.key]: side }))}
                              className="mt-1"
                            />
                            <span className="min-w-0 break-words">
                              {conflict.key === "educationEntries" || conflict.key === "experienceEntries"
                                ? t("entries", { count: Number(value) })
                                : value}
                              <span className="ml-2 text-xs text-soft-ink">
                                {side === "keep" ? survivor.fullName : duplicate.fullName}
                              </span>
                            </span>
                          </label>
                        ))}
                      </fieldset>
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}

          <p className="text-xs text-soft-ink">{t("irreversible", { name: duplicate.fullName })}</p>
        </>
      ) : null}

      {error ? <Callout tone="danger">{error}</Callout> : null}

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
          {t("cancel")}
        </Button>
        <Button type="submit" variant="destructive" disabled={pending || !preview || blocked}>
          {pending ? t("merging") : t("confirm")}
        </Button>
      </DialogFooter>
    </form>
  );
}
