"use client";

import { ClipboardCheck } from "lucide-react";

import { Button } from "@/components/ui/button";
import { ScorecardList } from "@/features/candidates/candidate-profile/ScorecardList";
import { EvaluationDialog } from "@/features/candidates/EvaluationDialog";
import { useTranslations } from "next-intl";

import type { ProfileSectionProps, ProfileTabSection } from "./types";

function ScorecardsSection({ context }: ProfileSectionProps) {
  const t = useTranslations("candidates.profileTabs");
  const { candidateId, workspaceId, candidateName, candidateAvatarUrl, focusedApplication, scorecards, hiddenScorecardCount } = context;

  return (
    <>
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          {scorecards.length > 0
            ? t("evaluationCount", { count: scorecards.length })
            : // With hidden scorecards the list below says so; "nobody" would be false.
              hiddenScorecardCount === 0
              ? t("noEvaluations")
              : null}
        </p>
        {focusedApplication ? (
          <EvaluationDialog
            candidateId={candidateId}
            workspaceId={workspaceId}
            applicationId={focusedApplication.id}
            stageName={focusedApplication.currentStageName}
            subject={{
              name: candidateName,
              avatarUrl: candidateAvatarUrl,
              jobTitle: focusedApplication.jobTitle,
            }}
            trigger={
              <Button size="sm">
                <ClipboardCheck className="size-4" />
                {t("addEvaluation")}
              </Button>
            }
          />
        ) : (
          <Button size="sm" disabled title={t("noApplicationToScore")}>
            <ClipboardCheck className="size-4" />
            {t("addEvaluation")}
          </Button>
        )}
      </div>
      <ScorecardList
        scorecards={scorecards}
        hiddenCount={hiddenScorecardCount}
      />
    </>
  );
}

export const scorecardsSection: ProfileTabSection = {
  id: "scorecards",
  region: "evaluation",
  order: 10,
  Component: ScorecardsSection,
};
