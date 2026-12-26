"use client";

import { useState, useTransition, useRef } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "@/lib/notification-island/toast";

import { HoneypotField } from "@/components/HoneypotField";
import { HONEYPOT_FIELD } from "@/lib/honeypot";
import { cn } from "@/lib/utils";
import { startResumeSelection } from "@/features/applications/resume-selection";
import type { ApplicationFieldVisibility } from "@/features/jobs/config";
import { applyToJobAction } from "@/features/portal/actions";
import {
  maxResumeFileSize,
  resolveResumeContentType,
} from "@/lib/storage-validation";

type Question = {
  id: string;
  key: string;
  label: string;
  type: string;
  required: boolean;
  minLength: number | null;
  placeholder: string | null;
  options: unknown;
  description: string | null;
  optionDescriptions: readonly string[];
  agreeLabel: string | null;
  disagreeLabel: string | null;
};

export function JobApplyForm({
  jobId,
  questions,
  resumeVisibility,
  legalConfigured,
  consentText,
}: {
  jobId: string;
  questions: Question[];
  resumeVisibility: ApplicationFieldVisibility;
  /** With legal pages configured the candidate ticks a box; otherwise they see a notice. */
  legalConfigured: boolean;
  /** The workspace's consent text (or the default notice), same as the hosted form. */
  consentText: string;
}) {
  const router = useRouter();
  const t = useTranslations("features.portal.JobApplyForm");
  const tApply = useTranslations("features.applications.applyForm.errors");
  const [isPending, start] = useTransition();
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const resumeSelection = useRef(0);
  const resumeBusy = useRef(false);
  const [resumeFile, setResumeFile] = useState<File | null>(null);
  const [resumeKey, setResumeKey] = useState<string | null>(null);
  const [consentGiven, setConsentGiven] = useState(false);
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  function setAnswer(key: string, value: string) {
    setAnswers((prev) => ({ ...prev, [key]: value }));
  }

  async function uploadResume(file: File, contentType: string): Promise<string> {
    // Get presigned URL
    const res = await fetch("/api/portal/storage/resume", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        filename: file.name,
        contentType,
        contentLength: file.size,
      }),
    });

    if (!res.ok) {
      const data = await res.json();
      throw new Error(data.error || "Upload failed");
    }

    const { uploadUrl, key } = await res.json();

    // Upload file
    const uploadRes = await fetch(uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": contentType },
      body: file,
    });

    if (!uploadRes.ok) {
      throw new Error("Failed to upload file");
    }

    return key;
  }

  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || isPending || resumeVisibility === "disabled") return;

    const contentType = resolveResumeContentType(file);
    if (!contentType || file.size > maxResumeFileSize) {
      toast.error(t(contentType ? "resumeTooLarge" : "invalidResumeType"));
      return;
    }

    const isCurrent = startResumeSelection(resumeSelection);
    setResumeFile(file);
    setResumeKey(null);
    resumeBusy.current = true;
    setUploading(true);
    try {
      const key = await uploadResume(file, contentType);
      if (isCurrent()) setResumeKey(key);
    } catch (err) {
      if (!isCurrent()) return;
      console.error("Resume upload error:", err);
      toast.error(t("uploadFailed"));
      setResumeFile(null);
    } finally {
      if (isCurrent()) {
        resumeBusy.current = false;
        setUploading(false);
      }
    }
  }

  function submit(e: React.SyntheticEvent<HTMLFormElement>) {
    e.preventDefault();
    if (isPending || resumeBusy.current) return;
    if (resumeVisibility === "required" && !resumeKey) {
      toast.error(tApply("resumeRequired"));
      return;
    }
    const honeypot = new FormData(e.currentTarget).get(HONEYPOT_FIELD);
    start(async () => {
      const result = await applyToJobAction({
        jobId,
        honeypot: typeof honeypot === "string" ? honeypot : undefined,
        answers,
        resumeKey: resumeVisibility === "disabled" ? undefined : resumeKey ?? undefined,
        resumeFileName: resumeKey ? resumeFile?.name : undefined,
        resumeFileType: resumeKey && resumeFile ? resolveResumeContentType(resumeFile) ?? undefined : undefined,
        resumeFileSize: resumeKey ? resumeFile?.size : undefined,
        consentGiven,
      });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success(t("applicationSubmitted"));
      router.push(`/portal/applications/${result.applicationId}`);
    });
  }

  return (
    <form onSubmit={submit} className="space-y-6">
      <HoneypotField />
      {resumeVisibility !== "disabled" ? (
      <div className="rounded-xl border border-border bg-card p-5">
        <h2 className="mb-2 text-sm font-semibold text-foreground">{t("resumeHeading")}{resumeVisibility === "required" ? <span className="ml-1 text-destructive">*</span> : null}</h2>
        <p className="mb-4 text-xs text-muted-foreground">
          {t("resumeHint")}
        </p>

        <input
          ref={fileInputRef}
          type="file"
          accept=".pdf,.doc,.docx,.txt,.json"
          onChange={handleFileChange}
          className="hidden"
        />

        {resumeFile ? (
          <div className="flex items-center gap-3 rounded-lg border border-border bg-muted/50 p-3">
            <svg className="size-5 shrink-0 text-muted-foreground" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 14.25v-2.625a3.375 3.375 0 0 0-3.375-3.375h-1.5A1.125 1.125 0 0 1 13.5 7.125v-1.5a3.375 3.375 0 0 0-3.375-3.375H8.25m2.25 0H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 0 0-9-9Z" />
            </svg>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-foreground">{resumeFile.name}</p>
              <p className="text-xs text-muted-foreground">
                {t("fileSize", { size: (resumeFile.size / 1024 / 1024).toFixed(1) })}
              </p>
            </div>
            {uploading && (
              <div className="size-4 animate-spin rounded-full border-2 border-muted-foreground border-t-transparent" />
            )}
            {resumeKey && !uploading && (
              <svg className="size-5 text-success-olive" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="m4.5 12.75 6 6 9-13.5" />
              </svg>
            )}
            <button
              type="button"
              disabled={isPending}
              onClick={() => {
                startResumeSelection(resumeSelection);
                resumeBusy.current = false;
                setUploading(false);
                setResumeFile(null);
                setResumeKey(null);
                if (fileInputRef.current) fileInputRef.current.value = "";
              }}
              className="text-xs text-muted-foreground hover:text-foreground"
            >
              {t("remove")}
            </button>
          </div>
        ) : (
          <button
            type="button"
            disabled={isPending}
            onClick={() => fileInputRef.current?.click()}
            className={cn(
              "flex w-full items-center justify-center gap-2 rounded-lg border border-dashed border-border",
              "bg-muted/30 px-4 py-6 text-sm text-muted-foreground",
              "transition-colors hover:bg-muted/50 hover:text-foreground",
            )}
          >
            <svg className="size-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5m-13.5-9L12 3m0 0 4.5 4.5M12 3v13.5" />
            </svg>
            {t("clickToUpload")}
          </button>
        )}
      </div>
      ) : null}

      {/* Questions */}
      {questions.length > 0 && (
        <div className="rounded-xl border border-border bg-card p-5">
          <h2 className="mb-4 text-sm font-semibold text-foreground">{t("questionsHeading")}</h2>
          <div className="space-y-4">
            {questions.map((q) => q.type === "info" ? (
              <aside key={q.id} className="rounded-lg border border-border bg-muted/30 p-4">
                <h3 className="text-sm font-semibold text-foreground">{q.label}</h3>
                <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-muted-foreground">{q.description}</p>
              </aside>
            ) : (
              <div key={q.id} className="space-y-1.5">
                <label
                  htmlFor={q.key}
                  className="block text-sm font-medium text-foreground"
                >
                  {q.label}
                  {q.required && <span className="ml-1 text-destructive">*</span>}
                </label>
                {q.description ? (
                  <p className="whitespace-pre-wrap text-sm leading-relaxed text-muted-foreground">
                    {q.description}
                  </p>
                ) : null}
                {q.type === "textarea" ? (
                  <textarea
                    id={q.key}
                    value={answers[q.key] ?? ""}
                    onChange={(e) => setAnswer(q.key, e.target.value)}
                    placeholder={q.placeholder ?? undefined}
                    required={q.required}
                    rows={4}
                    minLength={q.minLength ?? undefined}
                    className={cn(
                      "w-full rounded-lg border border-border bg-card px-3.5 py-2.5 text-base sm:text-sm text-foreground",
                      "placeholder:text-muted-foreground",
                      "outline-none focus:ring-2 focus:ring-ring focus:border-transparent",
                      "transition-colors resize-none",
                    )}
                  />
                ) : q.type === "consent" ? (
                  <fieldset className="space-y-2">
                    <legend className="sr-only">{q.label}</legend>
                    {(["agree", "disagree"] as const).map((value) => (
                      <label key={value} className="flex cursor-pointer items-center gap-3 rounded-lg border border-border px-3 py-2.5 text-sm">
                        <input
                          type="radio"
                          name={q.key}
                          value={value}
                          checked={answers[q.key] === value}
                          onChange={() => setAnswer(q.key, value)}
                          required={q.required}
                          className="accent-primary"
                        />
                        {value === "agree"
                          ? q.agreeLabel ?? t("agreeDefault")
                          : q.disagreeLabel ?? t("disagreeDefault")}
                      </label>
                    ))}
                  </fieldset>
                ) : q.type === "select" && q.optionDescriptions.some(Boolean) ? (
                  <fieldset className="space-y-2">
                    <legend className="sr-only">{q.label}</legend>
                    {(Array.isArray(q.options) ? q.options : []).filter((option): option is string => typeof option === "string").map((option, optionIndex) => (
                      <label key={option} className="flex cursor-pointer items-start gap-3 rounded-lg border border-border p-3">
                        <input
                          type="radio"
                          name={q.key}
                          value={option}
                          checked={answers[q.key] === option}
                          onChange={() => setAnswer(q.key, option)}
                          required={q.required}
                          className="mt-1 accent-primary"
                        />
                        <span>
                          <span className="block text-sm font-medium text-foreground">{option}</span>
                          {q.optionDescriptions[optionIndex] ? (
                            <span className="mt-0.5 block text-sm text-muted-foreground">{q.optionDescriptions[optionIndex]}</span>
                          ) : null}
                        </span>
                      </label>
                    ))}
                  </fieldset>
                ) : q.type === "select" ? (
                  <select
                    id={q.key}
                    value={answers[q.key] ?? ""}
                    onChange={(e) => setAnswer(q.key, e.target.value)}
                    required={q.required}
                    className={cn("h-10 w-full rounded-lg border border-border bg-card px-3.5 text-base sm:text-sm text-foreground", "outline-none focus:ring-2 focus:ring-ring focus:border-transparent")}
                  >
                    <option value="">{t("selectOption")}</option>
                    {(Array.isArray(q.options) ? q.options : []).filter((option): option is string => typeof option === "string").map((option) => (
                      <option key={option} value={option}>{option}</option>
                    ))}
                  </select>
                ) : (
                  <input
                    id={q.key}
                    type={q.type === "email" ? "email" : q.type === "url" ? "url" : "text"}
                    value={answers[q.key] ?? ""}
                    onChange={(e) => setAnswer(q.key, e.target.value)}
                    placeholder={q.placeholder ?? undefined}
                    required={q.required}
                    minLength={q.minLength ?? undefined}
                    className={cn(
                      "h-10 w-full rounded-lg border border-border bg-card px-3.5 text-base sm:text-sm text-foreground",
                      "placeholder:text-muted-foreground",
                      "outline-none focus:ring-2 focus:ring-ring focus:border-transparent",
                      "transition-colors",
                    )}
                  />
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {legalConfigured ? (
        <label className="flex items-start gap-2 text-sm text-muted-foreground">
          <input
            type="checkbox"
            checked={consentGiven}
            onChange={(event) => setConsentGiven(event.target.checked)}
            className="mt-0.5"
          />
          <span>{consentText}</span>
        </label>
      ) : (
        <p className="text-xs text-muted-foreground">{t("consentNotice")}</p>
      )}

      <div className="flex justify-end">
        <button
          type="submit"
          disabled={isPending || uploading}
          className={cn(
            "rounded-lg bg-foreground px-6 py-2.5 text-sm font-semibold text-background",
            "transition-all duration-150 hover:bg-foreground/90",
            "active:scale-[0.97]",
            "disabled:opacity-40 disabled:cursor-not-allowed disabled:active:scale-100",
          )}
        >
          {isPending ? t("submitting") : t("submit")}
        </button>
      </div>
    </form>
  );
}
