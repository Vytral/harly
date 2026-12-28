"use client";

import Link from "next/link";
import type { Route } from "next";
import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";

import type { MovePreview, MovePreviewRow, SkipCount } from "./move-report";

/** Who is emailed given the choice on screen, and why the rest are not. */
export function moveOutcome(preview: MovePreview, checked: boolean | null) {
  const byDefault = preview.told > 0;
  const on = checked ?? byDefault;
  if (!on) return { on, told: 0, skipped: [] as SkipCount[] };
  return byDefault
    ? { on, told: preview.told, skipped: preview.skippedByDefault }
    : { on, told: preview.toldIfAsked, skipped: preview.skippedIfAsked };
}

/** The language written in the reader's own language, e.g. "Spanish". */
function useLanguageName() {
  const names = new Intl.DisplayNames([useLocale()], { type: "language" });
  return (code: string) => names.of(code) ?? code;
}

export function RuleLink({ href }: { href: string }) {
  const t = useTranslations("features.comms.movePreview");
  return (
    <Link
      href={href as Route}
      className="rounded-sm font-medium text-near-ink underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {t("changeRule")}
    </Link>
  );
}

/** The one-glance answer: how many are told and when, who is not, and the team. */
export function MoveSummary({
  preview,
  checked,
}: {
  preview: MovePreview;
  checked: boolean | null;
}) {
  const t = useTranslations("features.comms.movePreview");
  const { on, told, skipped } = moveOutcome(preview, checked);
  return (
    <div className="space-y-1 text-caption text-soft-ink" role="status">
      {preview.blocked > 0 ? (
        <p className="font-medium text-danger-rust">{t("blocked", { count: preview.blocked })}</p>
      ) : null}
      {preview.toldIfAsked > 0 ? (
        <p className="text-near-ink">
          {told === 0
            ? t("toldNone")
            : preview.minutes > 0
              ? t("toldLater", { count: told, minutes: preview.minutes })
              : t("toldNow", { count: told })}
        </p>
      ) : null}
      {on
        ? skipped.map((item) => (
            <p key={item.reason}>
              {t("notEmailed", { count: item.count, reason: t(`reasons.${item.reason}`) })}
            </p>
          ))
        : null}
      <p>{t("team", { count: preview.team.count })}</p>
      {preview.team.byRule > 0 ? <p>{t("teamByRule", { count: preview.team.byRule })}</p> : null}
      {preview.noProvider ? <p>{t("noProvider")}</p> : null}
    </div>
  );
}

/** Per person detail: addresses, languages, the email itself and teammates. */
export function MoveDetails({
  preview,
  checked,
  onPage,
}: {
  preview: MovePreview;
  checked: boolean | null;
  onPage: (page: number) => void;
}) {
  const t = useTranslations("features.comms.movePreview");
  const language = useLanguageName();
  const [showEmail, setShowEmail] = useState(false);
  const byDefault = preview.told > 0;
  const on = checked ?? byDefault;
  const { sample, team } = preview;

  const outcome = (row: MovePreviewRow) => {
    if (row.blocked) return t(`cannotMove.${row.blocked}`);
    if (row.unchanged) return t("unchanged");
    const reason = byDefault && on ? row.byDefault : row.ifAsked;
    if (reason) return t("rowNot", { reason: t(`reasons.${reason}`) });
    return on ? t("rowTold") : t("rowNotChosen");
  };

  return (
    <details className="group rounded-[var(--radius-inner)] border border-hairline">
      <summary className="flex min-h-11 cursor-pointer items-center rounded-[var(--radius-inner)] px-3 text-sm font-medium text-near-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-9">
        {t("details")}
      </summary>
      <div className="space-y-3 border-t border-hairline p-3 text-caption text-soft-ink">
        <ul className="space-y-2">
          {preview.rows.map((row) => (
            <li key={row.applicationId} className="min-w-0 break-words">
              <p className="font-medium text-near-ink">{row.name ?? t("hiddenPerson")}</p>
              {row.email ? <p className="break-all">{row.email}</p> : null}
              <p>
                {outcome(row)}
                {row.language && !row.blocked ? ` · ${language(row.language)}` : ""}
              </p>
            </li>
          ))}
        </ul>
        {preview.pages > 1 ? (
          <div className="flex items-center justify-between gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={preview.page === 0}
              onClick={() => onPage(preview.page - 1)}
            >
              {t("previous")}
            </Button>
            <span className="tabular-nums">
              {t("page", { page: preview.page + 1, pages: preview.pages })}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={preview.page + 1 >= preview.pages}
              onClick={() => onPage(preview.page + 1)}
            >
              {t("next")}
            </Button>
          </div>
        ) : null}
        {sample ? (
          <div className="space-y-2">
            <p>
              {sample.teamName ? t("fromTeam", { name: sample.teamName }) : t("fromPerson")}
              {" · "}
              {language(sample.language)}
            </p>
            {sample.masked ? <p>{t("masked")}</p> : null}
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-expanded={showEmail}
              onClick={() => setShowEmail((value) => !value)}
            >
              {showEmail ? t("hideEmail") : t("showEmail")}
            </Button>
            {showEmail ? (
              // No scripts, no same origin: a workspace template is shown, not run.
              <iframe
                title={t("frameTitle")}
                sandbox=""
                srcDoc={sample.html}
                className="h-72 w-full rounded-[var(--radius-inner)] border border-hairline bg-white"
              />
            ) : null}
          </div>
        ) : null}
        {team.names && team.names.length > 0 ? (
          <div>
            <p className="font-medium text-near-ink">{t("teamTitle")}</p>
            <p className="break-words">
              {team.names.join(", ")}
              {team.count > team.names.length
                ? ` ${t("teamMore", { count: team.count - team.names.length })}`
                : ""}
            </p>
          </div>
        ) : null}
      </div>
    </details>
  );
}
