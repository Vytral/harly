"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { Users } from "lucide-react";
import { toast } from "@/lib/notification-island/toast";

import { detectCandidateDuplicatesAction } from "@/features/candidates/ai-actions";
import {
  dismissDuplicateAction,
  restoreDuplicateAction,
} from "@/features/candidates/duplicate-actions";
import type { DuplicateReason } from "@/features/candidates/duplicate-signals";
import { AiButton } from "@/components/ui/AiButton";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { MergeCandidatesDialog } from "@/features/candidates/MergeCandidatesDialog";

type Suspect = {
  candidateId: string;
  fullName: string;
  email: string;
  confidence: "high" | "medium";
  reasons: DuplicateReason[];
  /** The model's explanation, when the AI confirmed the match. */
  aiReason?: string;
};

type DismissedCandidate = { candidateId: string; fullName: string; email: string };

export function DuplicateDetectionCard({
  candidateId,
  candidateName,
  suspects,
  dismissed,
  aiConfigured,
  canMerge = false,
  canDismiss = false,
}: {
  candidateId: string;
  candidateName: string;
  suspects: Suspect[];
  /** Candidates a recruiter marked as "not a duplicate" of this one. */
  dismissed: DismissedCandidate[];
  aiConfigured: boolean;
  /** The viewer may edit and delete candidates (the server checks again). */
  canMerge?: boolean;
  /** The viewer may edit candidates (the server checks again). */
  canDismiss?: boolean;
}) {
  const [mergeWith, setMergeWith] = useState<{ candidateId: string; fullName: string } | null>(null);
  const mergeLabel = useTranslations("features.candidates.merge");
  const t = useTranslations("features.candidates.DuplicateDetectionCard");
  const locale = useLocale();
  const router = useRouter();
  const [aiMatches, setAiMatches] = useState<Suspect[] | null>(null);
  const [isPending, startTransition] = useTransition();

  const visible = aiMatches ?? suspects;
  // Same-name matches are weak evidence; the model can weigh headline and skills.
  const canVerify = aiConfigured && aiMatches === null && suspects.some((s) => s.confidence === "medium");

  // "Same name and same location": the first reason as is, the rest lowercased.
  function reasonText(suspect: Suspect) {
    const phrases = suspect.reasons.map((reason, index) => {
      const text = t(`reasons.${reason}`);
      return index === 0 ? text : text.charAt(0).toLocaleLowerCase(locale) + text.slice(1);
    });
    return new Intl.ListFormat(locale, { style: "long", type: "conjunction" }).format(phrases);
  }

  function runAiCheck() {
    startTransition(async () => {
      const result = await detectCandidateDuplicatesAction({ candidateId });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      setAiMatches(result.matches);
    });
  }

  function dismiss(other: Suspect) {
    startTransition(async () => {
      const result = await dismissDuplicateAction({ candidateId, otherCandidateId: other.candidateId });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      setAiMatches((current) => current && current.filter((m) => m.candidateId !== other.candidateId));
      toast.success(t("dismissedToast", { name: other.fullName }));
      router.refresh();
    });
  }

  function restore(other: DismissedCandidate) {
    startTransition(async () => {
      const result = await restoreDuplicateAction({ candidateId, otherCandidateId: other.candidateId });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      setAiMatches(null);
      toast.success(t("restoredToast", { name: other.fullName }));
      router.refresh();
    });
  }

  if (visible.length === 0 && dismissed.length === 0) return null;

  const mergeDialog = mergeWith ? (
    <MergeCandidatesDialog
      open
      onOpenChange={(open) => {
        if (!open) setMergeWith(null);
      }}
      current={{ candidateId, fullName: candidateName }}
      other={mergeWith}
    />
  ) : null;

  // Hide matches already dismissed in this session even before the refresh lands.
  const shown = visible.filter((m) => !dismissed.some((d) => d.candidateId === m.candidateId));

  return (
    <div className="space-y-3">
      {shown.length > 0 ? (
        <Card className="border-warning-clay/30 bg-warning-clay/5">
          <CardContent className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-warning-clay">
                <Users className="size-4 shrink-0" />
                <p className="text-sm font-medium">{t("possibleDuplicates", { count: shown.length })}</p>
              </div>
              {canVerify ? (
                <AiButton
                  size="sm"
                  variant="outline"
                  onClick={runAiCheck}
                  loading={isPending}
                  loadingText={t("checking")}
                >
                  {t("verifyWithAi")}
                </AiButton>
              ) : null}
            </div>
            <ul className="space-y-3">
              {shown.map((m) => (
                <li key={m.candidateId} className="flex flex-wrap items-center justify-between gap-3 text-sm">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link
                        href={`/dashboard/candidates/${m.candidateId}`}
                        className="block truncate font-medium hover:underline"
                      >
                        {m.fullName}
                      </Link>
                      <span
                        className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                          m.confidence === "high"
                            ? "bg-destructive/10 text-destructive"
                            : "bg-warning-clay/15 text-warning-clay"
                        }`}
                      >
                        {m.confidence === "high" ? t("likelyDuplicate") : t("possibleMatch")}
                      </span>
                    </div>
                    <p className="truncate text-xs text-muted-foreground">{reasonText(m)}</p>
                    {m.aiReason ? <p className="text-xs text-muted-foreground">{m.aiReason}</p> : null}
                  </div>
                  <span className="flex shrink-0 items-center gap-2">
                    {canDismiss ? (
                      <Button size="sm" variant="ghost" disabled={isPending} onClick={() => dismiss(m)}>
                        {t("notDuplicate")}
                      </Button>
                    ) : null}
                    {canMerge ? (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setMergeWith({ candidateId: m.candidateId, fullName: m.fullName })}
                      >
                        {mergeLabel("action")}
                      </Button>
                    ) : null}
                  </span>
                </li>
              ))}
            </ul>
            {mergeDialog}
          </CardContent>
        </Card>
      ) : null}

      {dismissed.length > 0 ? (
        <ul className="space-y-1 text-xs text-muted-foreground">
          {dismissed.map((d) => (
            <li key={d.candidateId} className="flex flex-wrap items-center gap-2">
              <span>{t("markedNotDuplicate", { name: d.fullName })}</span>
              {canDismiss ? (
                <Button
                  size="sm"
                  variant="link"
                  className="h-auto p-0 text-xs"
                  disabled={isPending}
                  onClick={() => restore(d)}
                >
                  {t("undo")}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
