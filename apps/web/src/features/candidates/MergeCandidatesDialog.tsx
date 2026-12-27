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
import type { MergeBlocker, MergeCandidateSummary, MergePreview } from "@/features/candidates/merge";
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

const LOSS_KEYS = ["sessions", "password", "links", "invitations", "tags", "poolEntry"] as const;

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
  onMerged,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The profile being viewed. */
  current: Candidate;
  /** The suspected duplicate. */
  other: Candidate;
  /** Stay on the current screen instead of opening the merged profile. */
  onMerged?: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg" className="max-h-[90dvh] overflow-y-auto">
        {open ? (
          <MergeForm
            current={current}
            other={other}
            onMerged={onMerged}
            onClose={() => onOpenChange(false)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function MergeForm({
  current,
  other,
  onMerged,
  onClose,
}: {
  current: Candidate;
  other: Candidate;
  onMerged?: () => void;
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
      onMerged={onMerged}
      onClose={onClose}
    />
  );
}

function MergeBody({
  survivor,
  duplicate,
  swapTarget,
  onSwap,
  onMerged,
  onClose,
}: {
  survivor: Candidate;
  duplicate: Candidate;
  swapTarget: Candidate;
  onSwap: () => void;
  onMerged?: () => void;
  onClose: () => void;
}) {
  const t = useTranslations("features.candidates.merge");
  const fields = useTranslations("features.candidates.merge.fields");
  const router = useRouter();
  const [loaded, setLoaded] = useState<{ preview: MergePreview } | null>(null);
  const blockerText = (blocker: MergeBlocker) =>
    t(`blockers.${blocker.code}`, { job: blocker.code === "sameJob" ? blocker.jobTitle : "" });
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
      if (result.success) setLoaded({ preview: result.preview });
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
        setError(result.blocker ? blockerText(result.blocker) : result.error);
        return;
      }
      toast.success(t("merged", { name: survivor.fullName }));
      onClose();
      if (onMerged) onMerged();
      else router.push(`/dashboard/candidates/${result.survivorId}` as Route);
      router.refresh();
    });
  }

  const preview = loaded?.preview ?? null;
  const moves = preview ? MOVE_KEYS.filter((key) => preview.moves[key] > 0) : [];
  const blockers = preview?.blockers ?? [];
  const blocked = blockers.length > 0;
  const losses = preview ? LOSS_KEYS.filter((key) => preview.losses[key] > 0) : [];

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

      {blocked ? (
        <Callout tone="danger">
          <ul className="list-disc space-y-1 pl-4">
            {blockers.map((blocker) => (
              <li key={blocker.code === "sameJob" ? blocker.jobId : blocker.code}>{blockerText(blocker)}</li>
            ))}
          </ul>
        </Callout>
      ) : null}

      {preview ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <Side heading={t("stays")} candidate={preview.survivor} />
            <Side heading={t("goes")} candidate={preview.duplicate} />
          </div>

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
          </section>

          <section className="space-y-1.5">
            <h3 className="text-sm font-medium text-near-ink">{t("lostTitle")}</h3>
            <ul className="list-disc space-y-1 pl-5 text-sm break-words text-soft-ink">
              <li>{t("losses.profile", { name: duplicate.fullName, email: preview.duplicate.email })}</li>
              {losses.map((key) => (
                <li key={key}>{t(`losses.${key}`, { count: preview.losses[key] })}</li>
              ))}
            </ul>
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

/** One of the two records, as it is now. */
function Side({ heading, candidate }: { heading: string; candidate: MergeCandidateSummary }) {
  const t = useTranslations("features.candidates.merge");
  const statuses = useTranslations("candidates.table");
  return (
    <section className="min-w-0 space-y-1 rounded-[var(--radius-inner)] bg-card-inset p-3 text-sm break-words">
      <h3 className="text-xs font-medium text-soft-ink">{heading}</h3>
      <p className="font-medium text-near-ink">{candidate.fullName}</p>
      <p className="text-soft-ink">{candidate.email}</p>
      {candidate.applications.length === 0 ? (
        <p className="text-soft-ink">{t("noApplications")}</p>
      ) : (
        <ul className="space-y-0.5 text-near-ink">
          {candidate.applications.map((application) => (
            <li key={application.id}>
              {application.jobTitle} · {statuses(application.status as "active")}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
