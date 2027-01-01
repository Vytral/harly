import Link from "next/link";
import type { Route } from "next";
import { getTranslations } from "next-intl/server";

import type { HubEntry } from "../hub";
import { IntegrationRow } from "./IntegrationRow";

const ORDER: Record<HubEntry["state"], number> = {
  needs_reconnect: 0,
  error: 1,
  degraded: 2,
  connected: 3,
  not_connected: 4,
};

/** Every integration in one list: the ones in use first, what is broken on top. */
export async function IntegrationHub({ entries }: { entries: HubEntry[] }) {
  const t = await getTranslations("features.integrationsHub");
  const inUse = entries.filter((entry) => entry.state !== "not_connected").sort((a, b) => ORDER[a.state] - ORDER[b.state]);
  const unused = entries.filter((entry) => entry.state === "not_connected");
  const link = "inline-block py-1 rounded-[var(--radius-sm)] underline underline-offset-4 hover:text-near-ink focus-visible:outline-2 focus-visible:outline-ring";

  return (
    <section id="integrations-status" aria-labelledby="integrations-status-title" className="scroll-mt-20 space-y-3">
      <div className="space-y-0.5">
        <h2 id="integrations-status-title" className="text-heading font-semibold text-near-ink">
          {t("title")}
        </h2>
        <p className="text-small text-soft-ink">{t("description")}</p>
      </div>

      {inUse.length > 0 ? (
        <ul className="divide-y divide-hairline border-y border-hairline">
          {inUse.map((entry) => (
            <IntegrationRow key={entry.key} entry={entry} />
          ))}
        </ul>
      ) : (
        <p className="text-small text-soft-ink">{t("empty")}</p>
      )}

      <p className="flex flex-wrap gap-x-3 gap-y-1 text-small text-soft-ink">
        {unused.length > 0 ? <span>{t("notSetUp")}</span> : null}
        {unused.map((entry) => (
          <Link key={entry.key} href={entry.href as Route} className={link}>
            {t(`names.${entry.key}`)}
          </Link>
        ))}
      </p>
      <p className="text-small text-soft-ink">
        <Link href={"/settings/developers#webhooks" as Route} className={link}>
          {t("webhooks")}
        </Link>
      </p>
    </section>
  );
}
