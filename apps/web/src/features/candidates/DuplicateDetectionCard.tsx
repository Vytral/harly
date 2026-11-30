"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { AlertTriangle, Users } from "lucide-react";
import { toast } from "@/lib/notification-island/toast";

import { detectCandidateDuplicatesAction, type DuplicateMatch } from "@/features/candidates/ai-actions";
import { AiButton } from "@/components/ui/AiButton";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { MergeCandidatesDialog } from "@/features/candidates/MergeCandidatesDialog";

type SuspectCandidate = {
  candidateId: string;
  fullName: string;
  email: string;
};

export function DuplicateDetectionCard({
  candidateId,
  candidateName,
  suspects,
  aiConfigured,
  canMerge = false,
}: {
  candidateId: string;
  candidateName: string;
  suspects: SuspectCandidate[];
  aiConfigured: boolean;
  /** The viewer may edit and delete candidates (the server checks again). */
  canMerge?: boolean;
}) {
  const [mergeWith, setMergeWith] = useState<{ candidateId: string; fullName: string } | null>(null);
  const mergeLabel = useTranslations("features.candidates.merge");
  const t = useTranslations("features.candidates.DuplicateDetectionCard");
  const locale = useLocale();
  const [matches, setMatches] = useState<DuplicateMatch[] | null>(null);
  const [checked, setChecked] = useState(false);
  const [isPending, startTransition] = useTransition();

  if (suspects.length === 0 && !checked) return null;

  // Deterministic matches carry stable signal codes; AI matches keep their model-written reason.
  function matchReason(match: DuplicateMatch) {
    if (!match.signals || match.signals.length === 0) return match.reason;
    const signals = new Intl.ListFormat(locale, { style: "long", type: "conjunction" }).format(
      match.signals.map((signal) => t(`signals.${signal}`)),
    );
    return t("sharedIdentity", { signals });
  }

  function runAiCheck() {
    startTransition(async () => {
      const result = await detectCandidateDuplicatesAction({ candidateId });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      setMatches(result.matches);
      setChecked(true);
    });
  }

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

  // After AI check with no matches
  if (checked && matches !== null && matches.length === 0) {
    return null;
  }

  // Show AI-confirmed matches
  if (checked && matches !== null && matches.length > 0) {
    return (
      <Card className="border-warning-clay/30 bg-warning-clay/5">
        <CardContent className="space-y-3">
          <div className="flex items-center gap-2 text-warning-clay">
            <Users className="size-4 shrink-0" />
            <p className="text-sm font-medium">{t("possibleDuplicates")}</p>
          </div>
          <ul className="space-y-2">
            {matches.map((m) => (
              <li key={m.candidateId} className="flex items-center justify-between gap-3 text-sm">
                <div className="min-w-0">
                  <Link
                    href={`/dashboard/candidates/${m.candidateId}`}
                    className="font-medium hover:underline truncate block"
                  >
                    {m.fullName}
                  </Link>
                  <p className="text-xs text-muted-foreground truncate">{matchReason(m)}</p>
                </div>
                <span className="flex shrink-0 items-center gap-2">
                  <span
                    className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                      m.confidence === "high"
                        ? "bg-destructive/10 text-destructive"
                        : "bg-warning-clay/15 text-warning-clay"
                    }`}
                  >
                    {m.confidence === "high" ? t("likelyDuplicate") : t("possibleMatch")}
                  </span>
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
    );
  }

  // Initial state: suspects found, not yet AI-checked
  return (
    <Card className="border-warning-clay/20 bg-warning-clay/5">
      <CardContent className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 text-warning-clay">
          <AlertTriangle className="size-4 shrink-0" />
          <p className="text-sm">
            {t("similarNames", { count: suspects.length })}
          </p>
        </div>
        {aiConfigured ? (
          <AiButton
            size="sm"
            variant="outline"
            onClick={runAiCheck}
            loading={isPending}
            loadingText={t("checking")}
          >
            {t("verifyWithAi")}
          </AiButton>
        ) : (
          <div className="flex flex-wrap gap-2">
            {suspects.map((s) => (
              <span key={s.candidateId} className="flex items-center gap-1">
                <Button asChild size="sm" variant="outline">
                  <Link href={`/dashboard/candidates/${s.candidateId}`}>{t("viewCandidate", { name: s.fullName })}</Link>
                </Button>
                {canMerge ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setMergeWith({ candidateId: s.candidateId, fullName: s.fullName })}
                  >
                    {mergeLabel("action")}
                  </Button>
                ) : null}
              </span>
            ))}
          </div>
        )}
        {mergeDialog}
      </CardContent>
    </Card>
  );
}
