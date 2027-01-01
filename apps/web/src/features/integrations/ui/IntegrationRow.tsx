import Link from "next/link";
import type { Route } from "next";
import { getFormatter, getTranslations } from "next-intl/server";

import { Button } from "@/components/ui/button";
import { StatusPill, type StatusPillTone } from "@/components/ui/status-pill";

import type { HubEntry } from "../hub";
import { TestButton } from "./TestButton";

const TONE: Record<HubEntry["state"], StatusPillTone> = {
  connected: "success",
  degraded: "warning",
  needs_reconnect: "danger",
  error: "danger",
  not_connected: "neutral",
};

/** One integration: how it is, what to do about it, and what happened lately. */
export async function IntegrationRow({
  entry,
  onOwnPage = false,
  reconnectHref,
}: {
  entry: HubEntry;
  onOwnPage?: boolean;
  /** Starts the provider's sign-in again, on the page of an OAuth integration. */
  reconnectHref?: string;
}) {
  const t = await getTranslations("features.integrationsHub");
  const format = await getFormatter();
  const name = t(`names.${entry.key}`);
  const when = (iso: string) => format.dateTime(new Date(iso), { dateStyle: "medium", timeStyle: "short" });

  return (
    <li className="space-y-2 py-4" data-integration={entry.key}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h3 className="text-base font-semibold text-near-ink">{name}</h3>
        <StatusPill tone={TONE[entry.state]} size="sm">
          {t(`states.${entry.state}`)}
        </StatusPill>
        <div className="ml-auto flex flex-wrap items-center justify-end gap-2 max-sm:ml-0 max-sm:justify-start">
          {/* On its own page the settings are right above. */}
          {entry.canFix && !onOwnPage ? (
            <Button asChild variant={entry.problem ? "default" : "ghost"} size="sm">
              <Link href={entry.href as Route} aria-label={t(entry.problem === "auth" ? "reconnectNamed" : "configureNamed", { name })}>
                {t(entry.problem === "auth" ? "reconnect" : "configure")}
              </Link>
            </Button>
          ) : null}
          {reconnectHref && entry.canFix && (entry.problem === "auth" || entry.problem === "unreadable") ? (
            <Button asChild size="sm">
              <a href={reconnectHref} aria-label={t("reconnectNamed", { name })}>
                {t("reconnect")}
              </a>
            </Button>
          ) : null}
        </div>
      </div>

      <p className="text-small text-soft-ink break-words">
        {entry.account
          ? `${t(entry.personal ? "runsAs" : "account", { account: entry.account })} · `
          : null}
        {entry.lastOkAt ? t("lastSuccess", { time: when(entry.lastOkAt) }) : t("noSuccessYet")}
      </p>

      {entry.problem ? (
        <p className="text-small text-near-ink">
          <strong className="font-semibold">{t(`problems.${entry.problem}.what`)}</strong>{" "}
          {t(`problems.${entry.problem}.todo`)}
          {entry.lastErrorAt ? (
            <span className="text-soft-ink"> {t("lastProblem", { time: when(entry.lastErrorAt) })}</span>
          ) : null}
        </p>
      ) : null}

      <div className="flex flex-wrap items-start gap-2">
        {entry.canFix && entry.state !== "not_connected" ? <TestButton integration={entry.key} name={name} /> : null}
      </div>

      {entry.activity.length > 0 ? (
        <details className="text-small">
          <summary className="w-fit cursor-pointer rounded-[var(--radius-sm)] text-soft-ink focus-visible:outline-2 focus-visible:outline-ring">
            {t("activity.title")}
          </summary>
          <ul className="mt-2 space-y-1 border-l border-hairline pl-3 text-soft-ink">
            {entry.activity.map((item) => (
              <li key={`${item.at}-${item.activity}`} className="break-words">
                {when(item.at)}: {t(`activity.${item.activity}`)}
                {item.outcome ? ` (${t(`results.${item.outcome}`)})` : null}
                {item.actor ? ` ${t("activity.by", { actor: item.actor })}` : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </li>
  );
}
