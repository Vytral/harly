"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";

import { PortalExpectation } from "@/features/portal/PortalExpectation";
import { getCandidatePreviewContextAction } from "@/features/pipeline/candidate-preview-actions";

type PreviewContext = { company: string; workspaceDays: number | null; showStatus: boolean; now: Date };

const Context = createContext<PreviewContext | null>(null);

/** Loads, once per open editor, what the preview needs besides the stage itself. */
export function CandidatePreviewProvider({ jobId, children }: { jobId: string; children: ReactNode }) {
  const [value, setValue] = useState<PreviewContext | null>(null);
  useEffect(() => {
    let current = true;
    getCandidatePreviewContextAction({ jobId })
      .then((result) => {
        if (current && result.success) setValue({ ...result.context, now: new Date() });
      })
      // Without it there is no preview; the fields still work.
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [jobId]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

/** What a candidate entering this stage today would read under their progress. */
export function CandidatePreview({ nextStep, days }: { nextStep: string | null; days: number | null }) {
  const t = useTranslations("features.pipeline.CandidateStageFields");
  const context = useContext(Context);
  if (!context) return null;
  const effectiveDays = days ?? context.workspaceDays;
  return (
    <div role="group" aria-label={t("previewLabel")} className="rounded-[var(--radius-inner)] border border-hairline bg-card p-3">
      <p className="text-[11px] font-semibold uppercase tracking-wider text-soft-ink">{t("previewLabel")}</p>
      {!context.showStatus ? (
        <p className="mt-1 text-xs text-soft-ink">{t("previewStatusHidden")}</p>
      ) : !nextStep && effectiveDays === null ? (
        <p className="mt-1 text-xs text-soft-ink">{t("previewNothing")}</p>
      ) : (
        <PortalExpectation
          nextStep={nextStep}
          days={effectiveDays}
          enteredAt={context.now}
          now={context.now}
          company={context.company}
          className="mt-2"
        />
      )}
    </div>
  );
}
