"use client";

import Link from "next/link";
import type { Route } from "next";
import { useLocale, useTranslations } from "next-intl";

import { SwitchRow } from "@/features/applications/SwitchRow";
import { useViewerTimeZone } from "@/lib/date-hydration";

/** What a signed-in candidate is told about the parts of the form their profile fills. */

const linkClass =
  "inline-flex min-h-11 items-center text-sm font-medium underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--board-primary)]";

export function ProfileNotice({ items }: { items: string[] }) {
  const t = useTranslations("features.applications.profileReuse");
  const locale = useLocale();
  if (items.length === 0) return null;
  return (
    <section
      aria-labelledby="profile-reuse-title"
      className="rounded-lg border border-zinc-200 bg-zinc-50 p-4 text-sm text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900/60 dark:text-zinc-300"
    >
      <h2 id="profile-reuse-title" className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
        {t("title")}
      </h2>
      <p className="mt-1 break-words">
        {t("reused", { items: new Intl.ListFormat(locale).format(items) })}
      </p>
      <p className="mt-1">{t("changes")}</p>
      <Link href={"/portal/profile" as Route} className={linkClass}>
        {t("openProfile")}
      </Link>
    </section>
  );
}

export function ProfileResume({
  resume,
  required,
  replaced,
  onSkip,
  onUse,
}: {
  resume: { fileName: string; uploadedAt: Date };
  required?: boolean;
  /** Another file is chosen instead. */
  replaced?: boolean;
  onSkip?: () => void;
  onUse?: () => void;
}) {
  const viewerZone = useViewerTimeZone();
  const t = useTranslations("features.applications.profileReuse.resume");
  const locale = useLocale();
  const date = new Intl.DateTimeFormat(locale, { timeZone: viewerZone, dateStyle: "medium" }).format(resume.uploadedAt);
  if (onUse) {
    return (
      <div className="mt-3 text-sm text-zinc-600 dark:text-zinc-400">
        {replaced ? <p>{t("replacing")}</p> : null}
        <button type="button" onClick={onUse} className={`${linkClass} break-all text-left`}>
          {t("useProfile", { name: resume.fileName })}
        </button>
      </div>
    );
  }
  return (
    <div className="mt-3 text-sm">
      <p className="break-words font-medium text-foreground">
        {t("using", { name: resume.fileName, date })}
      </p>
      <div className="flex flex-wrap gap-x-5">
        <label
          htmlFor="resumeFile"
          className={`${linkClass} cursor-pointer`}
        >
          {t("uploadNew")}
        </label>
        {required ? null : (
          <button type="button" onClick={onSkip} className={linkClass}>
            {t("skip")}
          </button>
        )}
      </div>
    </div>
  );
}

export function SaveToProfile({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  const t = useTranslations("features.applications.profileReuse.save");
  return (
    <div className="rounded-lg border border-zinc-200 p-4 text-sm text-zinc-600 dark:border-zinc-800 dark:text-zinc-400">
      <SwitchRow checked={checked} onChange={onChange}>
        {t("label")}
      </SwitchRow>
      <p>{t("hint")}</p>
    </div>
  );
}
