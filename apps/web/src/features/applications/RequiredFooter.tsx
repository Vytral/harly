"use client";

import { useTranslations } from "next-intl";

/** On a phone, what is still missing and a way to the next of it. */
export function RequiredFooter({ count, onNext }: { count: number; onNext: () => void }) {
  const t = useTranslations("features.applications.drafts.footer");
  return (
    <div
      aria-live="polite"
      className="sticky bottom-0 z-10 -mx-1 border-t border-zinc-200 bg-white/95 px-1 py-2 backdrop-blur sm:hidden dark:border-zinc-800 dark:bg-zinc-950/95"
    >
      {count > 0 ? (
        <button
          type="button"
          onClick={onNext}
          className="flex min-h-11 w-full items-center justify-center text-sm font-semibold text-zinc-800 underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-[color:var(--board-primary)] dark:text-zinc-200"
        >
          {t("left", { count })}
        </button>
      ) : (
        <p className="flex min-h-11 items-center justify-center text-sm text-zinc-600 dark:text-zinc-400">
          {t("ready")}
        </p>
      )}
    </div>
  );
}
