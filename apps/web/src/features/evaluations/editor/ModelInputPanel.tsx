"use client";

import { useEffect, useId, useState } from "react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { LoadingState } from "@/components/ui/loading-state";
import { useSafeTransition } from "@/components/ui/use-safe-transition";

import type { ModelInput } from "./data";
import { modelInputAction } from "./actions";
import { NativeSelect } from "./parts";
import { usePreviewApplications } from "./TargetPicker";

export function ModelInputPanel({ jobId, canReadApplications }: { jobId: string; canReadApplications: boolean }) {
  const t = useTranslations("features.criteriaEditor.model");
  const tLoading = useTranslations("features.criteriaEditor");
  const tPreview = useTranslations("features.criteriaEditor.preview");
  const applications = usePreviewApplications(jobId, canReadApplications);
  const [choice, setChoice] = useState("sample");
  const [input, setInput] = useState<ModelInput | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start, failure] = useSafeTransition();
  const selectId = useId();

  function load(next: string) {
    setChoice(next);
    setError(null);
    start(async () => {
      const target = next === "sample" ? { sampleText: tPreview("sampleDefault") } : { applicationId: next };
      const result = await modelInputAction({ jobId, target });
      if (result.success) setInput(result.data);
      else {
        setInput(null);
        setError(result.error);
      }
    });
  }

  // The sample is shown as soon as the tab opens.
  useEffect(() => {
    const timer = setTimeout(() => load("sample"));
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobId]);

  return (
    <Card className="gap-4 p-4 sm:p-5">
      <p className="text-[13.5px] text-soft-ink">{t("intro")}</p>
      {applications && applications.length > 0 ? (
        <div className="space-y-1.5">
          <label htmlFor={selectId} className="text-[13px] font-medium text-near-ink">{t("candidate")}</label>
          <NativeSelect id={selectId} value={choice} onChange={(event) => load(event.target.value)}>
            <option value="sample">{tPreview("sample")}</option>
            {applications.map((application) => (
              <option key={application.applicationId} value={application.applicationId}>{application.name}</option>
            ))}
          </NativeSelect>
        </div>
      ) : null}
      {pending ? <LoadingState shape="rows" count={3} label={tLoading("loading")} /> : null}
      {error || failure ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-[13px] text-danger-rust">
          {error ?? failure?.message}
          <Button type="button" size="sm" variant="outline" onClick={() => load(choice)}>{t("retry")}</Button>
        </div>
      ) : null}
      {input && !pending ? (
        <div className="space-y-3">
          <ul className="space-y-1 text-[13.5px] text-near-ink">
            <li>{input.aiConfigured ? t("sentTo", { provider: input.provider ?? "", model: input.modelId ?? "" }) : t("aiOff")}</li>
            <li>{input.anonymized ? t("anonymizedOn") : t("anonymizedOff")}</li>
            <li>{t("twoCalls")}</li>
          </ul>
          {[[t("instructions"), input.instructions] as const, ...input.prompts.map(
            (prompt, index) => [t("request", { number: index + 1, total: input.prompts.length }), prompt] as const,
          )].map(([title, text], index) => (
            <details key={title} open={index > 0}>
              <summary className="cursor-pointer rounded text-[13px] font-semibold text-near-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink">
                {title}
              </summary>
              <pre
                tabIndex={0}
                aria-label={title}
                className="mt-2 max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-[var(--radius-inner)] bg-card-inset p-3 text-[12px] leading-5 text-near-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
              >
                {text}
              </pre>
            </details>
          ))}
        </div>
      ) : null}
    </Card>
  );
}
