"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";

import { saveDraftAction } from "./actions";
import type { DraftContent } from "./content";

/** "Continue later": a copy on the server and a link by email, only on request. */
export function SaveForLater({
  jobSlug,
  workspaceSlug,
  content,
  handle,
  online,
  captchaToken,
  onSaved,
  onSpentCaptcha,
}: {
  jobSlug: string;
  workspaceSlug?: string;
  content: DraftContent;
  handle?: string;
  online: boolean;
  captchaToken: () => string | null;
  onSaved: (handle: string) => void;
  onSpentCaptcha: () => void;
}) {
  const t = useTranslations("features.applications.drafts.later");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const email = content.fields.email?.trim() ?? "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !content.fields.firstName?.trim()) return null;

  async function save() {
    if (!online) return setResult({ ok: false, message: t("offline") });
    setBusy(true);
    setResult(null);
    try {
      const saved = await saveDraftAction({
        jobSlug,
        workspaceSlug,
        content,
        handle,
        captchaToken: captchaToken(),
      });
      onSpentCaptcha();
      if (saved.ok) {
        onSaved(saved.handle);
        setResult({ ok: true, message: t("sent", { email }) });
      } else {
        setResult({ ok: false, message: t(`errors.${saved.code}`) });
      }
    } catch {
      setResult({ ok: false, message: t("offline") });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2 rounded-lg border border-zinc-200 p-4 text-sm text-zinc-600 dark:border-zinc-800 dark:text-zinc-400">
      <p className="font-semibold text-zinc-900 dark:text-zinc-100">{t("title")}</p>
      <p className="break-words">{t("body", { email })}</p>
      <button
        type="button"
        disabled={busy}
        onClick={() => void save()}
        className="inline-flex min-h-11 items-center justify-center rounded-lg border border-zinc-300 px-4 text-sm font-semibold text-zinc-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--board-primary)] disabled:opacity-60 dark:border-zinc-700 dark:text-zinc-200"
      >
        {t(busy ? "sending" : "submit")}
      </button>
      <p
        role="status"
        className={`break-words empty:hidden ${result && !result.ok ? "font-medium text-red-600 dark:text-red-400" : ""}`}
      >
        {result?.message}
      </p>
    </div>
  );
}
