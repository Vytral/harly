"use client";

import { useId, useRef, useState } from "react";
import { useTranslations } from "next-intl";

import { CaptchaWidget } from "@/components/CaptchaWidget";
import type { CaptchaProvider } from "@/lib/captcha";

import { subscribeToJobAlertsAction } from "./actions";
import type { AlertFilters } from "./matching";

export type JobAlertFormProps = {
  workspaceSlug: string;
  options: AlertFilters;
  captcha: { provider: CaptchaProvider; siteKey: string } | null;
  hasPrivacyPolicy: boolean;
  /** Shown but dead: the builder and the draft preview. */
  inert: boolean;
};

const CAPTCHA_FIELDS = ["cf-turnstile-response", "g-recaptcha-response", "h-captcha-response"];

export function JobAlertForm({
  workspaceSlug,
  options,
  captcha,
  hasPrivacyPolicy,
  inert,
  legalBasePath = "/legal",
}: JobAlertFormProps & { legalBasePath?: string }) {
  const t = useTranslations("features.jobAlerts.form");
  const id = useId();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string; email?: boolean } | null>(null);
  const [captchaResetKey, setCaptchaResetKey] = useState(0);
  const sending = useRef(false);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inert || sending.current) return;
    sending.current = true;
    setBusy(true);
    setResult(null);
    const data = new FormData(event.currentTarget);
    const chosen = (name: string) => data.getAll(name).map(String);
    try {
      const answer = await subscribeToJobAlertsAction({
        workspaceSlug,
        email: String(data.get("email") ?? ""),
        departments: chosen("departments"),
        locations: chosen("locations"),
        captchaToken: String(CAPTCHA_FIELDS.map((name) => data.get(name)).find(Boolean) ?? "") || null,
      });
      setResult(
        answer.ok
          ? { ok: true, message: t("sent") }
          : { ok: false, message: t(`errors.${answer.code}`), email: answer.code === "invalid" },
      );
    } catch {
      setResult({ ok: false, message: t("errors.offline") });
    } finally {
      // A token works once, whatever the answer was.
      setCaptchaResetKey((key) => key + 1);
      sending.current = false;
      setBusy(false);
    }
  }

  const groups = (["departments", "locations"] as const).filter((group) => options[group].length > 1);

  return (
    <section id="job-alerts" aria-labelledby={`${id}-title`} className="mb-8 border-b border-hairline pb-8 text-sm text-soft-ink">
      <h2 id={`${id}-title`} className="text-base font-semibold text-near-ink">{t("title")}</h2>
      <p className="mt-1">{t("body")}</p>
      <form onSubmit={submit} className="mt-4 max-w-md space-y-3">
        <fieldset disabled={inert} className="space-y-3">
          <div>
            <label htmlFor={`${id}-email`} className="block font-medium text-near-ink">{t("email")}</label>
            <div className="mt-1 flex flex-col gap-2 sm:flex-row">
              <input
                id={`${id}-email`}
                name="email"
                type="email"
                required
                autoComplete="email"
                maxLength={320}
                aria-invalid={result?.email || undefined}
                aria-describedby={`${id}-status`}
                className="min-h-11 min-w-0 flex-1 rounded-lg border border-soft-ink/70 bg-transparent px-3 text-base text-near-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-near-ink"
              />
              <button
                type="submit"
                disabled={busy}
                className="min-h-11 rounded-lg border border-soft-ink/70 px-4 font-semibold text-near-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-near-ink disabled:opacity-60"
              >
                {t(busy ? "sending" : "submit")}
              </button>
            </div>
          </div>
          {groups.length > 0 ? (
            <details>
              <summary className="cursor-pointer py-1 underline underline-offset-2">{t("choose")}</summary>
              <p className="mt-2 text-xs">{t("chooseHint")}</p>
              {groups.map((group) => (
                <fieldset key={group} className="mt-3">
                  <legend className="font-medium text-near-ink">{t(group)}</legend>
                  <div className="mt-1 flex flex-wrap gap-x-4">
                    {options[group].map((value) => (
                      <label key={value} className="flex min-h-9 items-center gap-2 break-words">
                        <input type="checkbox" name={group} value={value} className="size-4" />
                        {value}
                      </label>
                    ))}
                  </div>
                </fieldset>
              ))}
            </details>
          ) : null}
          {captcha ? <CaptchaWidget provider={captcha.provider} siteKey={captcha.siteKey} resetKey={captchaResetKey} /> : null}
        </fieldset>
        <p id={`${id}-status`} role="status" className={`font-medium ${result && !result.ok ? "text-red-600 dark:text-red-400" : "text-near-ink"}`}>
          {result?.message}
        </p>
        <p className="text-xs">
          {inert ? t("inactive") : t("privacy")}
          {!inert && hasPrivacyPolicy ? (
            <>
              {" "}
              <a href={`${legalBasePath}/privacy-policy`} className="underline underline-offset-2">{t("privacyLink")}</a>
            </>
          ) : null}
        </p>
      </form>
    </section>
  );
}
