"use client";

import { useId, useState } from "react";
import { useLocale, useTranslations } from "next-intl";

import { SwitchRow } from "../SwitchRow";
import type { useApplicationDraft } from "./useApplicationDraft";
import { useViewerTimeZone } from "@/lib/date-hydration";

const boxClass =
  "space-y-3 rounded-lg border border-zinc-200 bg-zinc-50 p-4 text-sm text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900/60 dark:text-zinc-300";
const buttonClass =
  "inline-flex min-h-11 items-center justify-center rounded-lg border border-zinc-300 bg-white px-4 text-sm font-semibold text-zinc-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--board-primary)] dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200";

/**
 * Above the form: what is kept on this device, a draft waiting for its owner,
 * what changed since it was written, and whether the connection is there.
 */
export function DraftNotices({
  draft,
  label,
}: {
  draft: ReturnType<typeof useApplicationDraft>;
  label: (name: string) => string;
}) {
  const viewerZone = useViewerTimeZone();
  const t = useTranslations("features.applications.drafts");
  const locale = useLocale();
  const id = useId();
  const [email, setEmail] = useState("");
  const [wrong, setWrong] = useState(false);
  const when = (at: number) =>
    new Intl.DateTimeFormat(locale, { timeZone: viewerZone, dateStyle: "medium", timeStyle: "short" }).format(at);
  const { pending, restored } = draft;

  function confirm() {
    setWrong(!draft.confirm(email));
  }

  return (
    <div className="space-y-3">
      <div role="status" className="space-y-3 empty:hidden">
        {draft.online ? null : <p className={boxClass}>{t(draft.keeping ? "offline" : "offlineNotKept")}</p>}
        {draft.sentElsewhere ? <p className={boxClass}>{t("sentElsewhere")}</p> : null}
        {draft.linkFailed ? <p className={boxClass}>{t("linkFailed")}</p> : null}
        {restored ? (
          <div className={boxClass}>
            <p>{t(restored.from === "link" ? "restoredFromLink" : "restored", { date: when(restored.savedAt) })}</p>
            {restored.resumeMissing ? <p>{t("resumeMissing")}</p> : null}
            {restored.changes ? (
              <div>
                <p className="font-semibold">{t("changed.title")}</p>
                <ul className="mt-1 list-disc space-y-1 pl-5">
                  {restored.changes.changedQuestions.length > 0 ? (
                    <li>{t("changed.questions", { questions: restored.changes.changedQuestions.join("; ") })}</li>
                  ) : null}
                  {restored.changes.removedAnswers > 0 ? (
                    <li>{t("changed.removed", { count: restored.changes.removedAnswers })}</li>
                  ) : null}
                  {restored.changes.newRequired.length > 0 ? (
                    <li>{t("changed.required", { fields: restored.changes.newRequired.map(label).join("; ") })}</li>
                  ) : null}
                  {restored.changes.consentChanged ? <li>{t("changed.consent")}</li> : null}
                </ul>
              </div>
            ) : null}
            <button type="button" className={buttonClass} onClick={() => void draft.startOver()}>
              {t("startOver")}
            </button>
          </div>
        ) : null}
      </div>

      {pending ? (
        <section aria-labelledby={`${id}-title`} className={boxClass}>
          <h2 id={`${id}-title`} className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
            {t("pending.title")}
          </h2>
          <p>{t("pending.body", { date: when(pending.savedAt) })}</p>
          <label className="block font-medium">
            {t("pending.email")}
            <input
              type="email"
              autoComplete="off"
              value={email}
              aria-invalid={wrong || undefined}
              aria-describedby={wrong ? `${id}-wrong` : undefined}
              onChange={(event) => {
                setEmail(event.target.value);
                setWrong(false);
              }}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                confirm();
              }}
              className="mt-1 h-11 w-full rounded-md border border-input bg-card px-3 text-base text-foreground"
            />
          </label>
          {wrong ? (
            <p id={`${id}-wrong`} role="alert" className="font-medium text-red-600 dark:text-red-400">
              {t("pending.wrong")}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <button type="button" className={buttonClass} onClick={confirm}>
              {t("pending.continue")}
            </button>
            <button type="button" className={buttonClass} onClick={draft.discardPending}>
              {t("startOver")}
            </button>
          </div>
        </section>
      ) : null}

      <div className="text-xs text-zinc-500 dark:text-zinc-400">
        <p>{t(draft.keeping ? "keptNotice" : "notKeptNotice")}</p>
        <SwitchRow checked={!draft.keeping} onChange={(off) => draft.setKeeping(!off)}>
          {t("dontKeep")}
        </SwitchRow>
      </div>
    </div>
  );
}
