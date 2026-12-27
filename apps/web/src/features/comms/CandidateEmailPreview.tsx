"use client";

import { useId, useState, useTransition } from "react";
import { useLocale, useTranslations } from "next-intl";

import { normalizeEmailLocale, supportedEmailLocales, type EmailLocale } from "@harly/config/email-locale";

import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";

import type { CandidateEmailPreview as Preview } from "./email-preview";
import { previewCandidateEmailAction } from "./email-rules-actions";

/** Shows the stage update as the candidate gets it, with the sender chosen above. */
export function CandidateEmailPreview({
  senderMode,
  senderName,
  sent,
}: {
  senderMode: "member" | "workspace";
  senderName: string;
  /** Whether the chosen rule or the workspace ever sends it. */
  sent: boolean;
}) {
  const t = useTranslations("features.comms.candidateEmails.preview");
  const interfaceLocale = useLocale();
  const id = useId();
  const [locale, setLocale] = useState<EmailLocale>(normalizeEmailLocale(interfaceLocale) ?? "en");
  const [preview, setPreview] = useState<{ locale: EmailLocale; data: Preview } | null>(null);
  const [failed, setFailed] = useState(false);
  const [pending, start] = useTransition();

  function load(next: EmailLocale) {
    setFailed(false);
    start(async () => {
      try {
        setPreview({ locale: next, data: await previewCandidateEmailAction(next) });
      } catch {
        setFailed(true);
      }
    });
  }

  return (
    <div className="space-y-3">
      <p className="text-small text-soft-ink">{t("description")}</p>
      {sent ? null : <p className="text-small text-soft-ink">{t("notSent")}</p>}
      <div className="flex flex-wrap items-end gap-2">
        <div className="space-y-1">
          <Label htmlFor={id}>{t("language")}</Label>
          <select
            id={id}
            value={locale}
            onChange={(event) => {
              const next = event.target.value as EmailLocale;
              setLocale(next);
              if (preview) load(next);
            }}
            className="h-9 rounded-[var(--radius-btn)] border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {supportedEmailLocales.map((option) => (
              <option key={option} value={option} lang={option}>
                {new Intl.DisplayNames([option], { type: "language" }).of(option)}
              </option>
            ))}
          </select>
        </div>
        <Button type="button" variant="outline" disabled={pending} onClick={() => load(locale)}>
          {pending ? t("loading") : t("show")}
        </Button>
      </div>
      {failed ? (
        <p role="alert" className="text-small font-medium text-danger-rust">
          {t("failed")}
        </p>
      ) : null}
      {preview ? (
        <div className="overflow-hidden rounded-[var(--radius-inner)] border border-hairline">
          <dl className="space-y-1 bg-card-inset px-3 py-2.5 text-small">
            <div className="flex flex-wrap gap-x-2">
              <dt className="text-soft-ink">{t("from")}</dt>
              <dd className="min-w-0 break-words text-near-ink">
                {senderMode === "workspace"
                  ? senderName.trim() || preview.data.defaultSenderName
                  : t("fromPerson")}
              </dd>
            </div>
            <div className="flex flex-wrap gap-x-2">
              <dt className="text-soft-ink">{t("subject")}</dt>
              <dd className="min-w-0 break-words text-near-ink" lang={preview.locale}>
                {preview.data.subject}
              </dd>
            </div>
            {preview.data.custom ? <p className="text-soft-ink">{t("customTemplate")}</p> : null}
          </dl>
          {/* No scripts, no same origin: a workspace template is shown, not run. */}
          <iframe title={t("frameTitle")} sandbox="" srcDoc={preview.data.html} className="h-96 w-full bg-white" />
        </div>
      ) : null}
    </div>
  );
}
