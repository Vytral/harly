"use client";

import { useEffect, useId, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";

import { InterviewTypesContext } from "@/features/pipeline/stage-editor/sections/interview-type.fields";

import { getJobInterviewTypeAction, setJobInterviewTypeAction } from "./dialog-actions";

type Loaded = Extract<Awaited<ReturnType<typeof getJobInterviewTypeAction>>, { ok: true }>["data"];

/**
 * Above the stages: the job's default interview type. It also gives the stage
 * rows the types to choose from. Shows nothing while there are none.
 */
export function JobInterviewType({ jobId, children }: { jobId: string; children: ReactNode }) {
  const t = useTranslations("features.scheduling.types");
  const id = useId();
  const [loaded, setLoaded] = useState<Loaded>();
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let live = true;
    getJobInterviewTypeAction(jobId).then(
      (result) => live && result.ok && setLoaded(result.data),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [jobId]);

  async function save(templateId: string | null) {
    if (!loaded) return;
    setSaving(true);
    setFailed(false);
    try {
      const result = await setJobInterviewTypeAction(jobId, templateId);
      if (result.ok) setLoaded({ ...loaded, templateId });
      else setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <InterviewTypesContext.Provider value={loaded?.templates ?? []}>
      {loaded?.templates.length ? (
        <div className="space-y-1.5 rounded-[var(--radius-inner)] bg-card-inset px-3 py-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor={id} className="text-xs font-medium text-near-ink">{t("jobLabel")}</label>
            <select
              id={id}
              value={loaded.templateId ?? ""}
              disabled={saving}
              onChange={(event) => void save(event.target.value || null)}
              className="h-8 max-w-full min-w-0 rounded-[var(--radius-btn)] border border-input bg-background px-2 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
            >
              <option value="">{t("noDefault")}</option>
              {loaded.templates.map((template) => (
                <option key={template.id} value={template.id}>{template.name}</option>
              ))}
            </select>
          </div>
        </div>
      ) : null}
      {failed ? <p role="alert" className="text-xs text-destructive">{t("defaultFailed")}</p> : null}
      {children}
    </InterviewTypesContext.Provider>
  );
}
