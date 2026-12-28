import type { Metadata } from "next";
import Link from "next/link";
import type { Route } from "next";

import { Announce } from "@/features/job-alerts/Announce";
import { saveAlertPreferencesAction, unsubscribeAlertsAction } from "@/features/job-alerts/actions";
import type { StoredFilters } from "@/features/job-alerts/matching";
import { findSubscription, preferenceOptions, workspaceOfAlerts } from "@/features/job-alerts/service";
import { readAlertToken } from "@/features/job-alerts/token";
import { getLocale, getTranslations } from "@/i18n/server";
import { translatorFor } from "@/i18n/translator";
import { resolveEmailLocale } from "@harly/config/email-locale";

export const dynamic = "force-dynamic";

/** The address is the credential: never indexed, never passed on as a referrer. */
export const metadata: Metadata = {
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

const button =
  "min-h-11 rounded-xl px-4 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

export default async function JobAlertPreferencesPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ saved?: string; confirmed?: string; unsubscribed?: string }>;
}) {
  const [{ token }, query] = await Promise.all([params, searchParams]);
  const claim = readAlertToken(token);
  const subscription = claim ? await findSubscription(claim.workspaceId, claim.subscriptionId) : null;
  const workspace = subscription ? await workspaceOfAlerts(subscription.workspaceId) : null;
  // The subscriber's language; a visitor's own once there is no subscription.
  const locale = subscription?.locale ? resolveEmailLocale(subscription.locale) : null;
  const t = locale
    ? translatorFor(locale, "pages.jobAlerts")
    : await getTranslations("pages.jobAlerts");

  if (!subscription || !workspace) {
    return (
      <main className="mx-auto max-w-md px-6 py-16">
        <h1 className="text-2xl font-semibold">{t(query.unsubscribed ? "goneTitle" : "invalidTitle")}</h1>
        <Announce message={t(query.unsubscribed ? "goneBody" : "invalidBody")} className="mt-3 text-muted-foreground" />
      </main>
    );
  }

  const options = await preferenceOptions(subscription);
  const chosen = subscription.filters as StoredFilters;
  const status = query.saved ? "saved" : query.confirmed && subscription.confirmedAt ? "confirmed" : null;

  return (
    <main lang={locale ?? (await getLocale())} className="mx-auto max-w-md px-6 py-16">
      <h1 className="text-2xl font-semibold">{t("title")}</h1>
      <p className="mt-3 text-muted-foreground break-words">
        {t(subscription.confirmedAt ? "intro" : "pending", { company: workspace.name, email: subscription.email })}
      </p>
      <Announce message={status ? t(status) : ""} className="mt-4 min-h-6 font-medium" />

      <form action={saveAlertPreferencesAction.bind(null, token)} className="mt-6 space-y-5">
        <p className="text-sm text-muted-foreground">{t("chooseHint")}</p>
        {(["departments", "locations"] as const).map((group) =>
          options[group].length ? (
            <fieldset key={group}>
              <legend className="font-medium">{t(group)}</legend>
              {options[group].map((value) => (
                <label key={value} className="flex min-h-11 items-center gap-3 break-words">
                  <input
                    type="checkbox"
                    name={group}
                    value={value}
                    defaultChecked={chosen[group]?.includes(value)}
                    className="size-4"
                  />
                  {value}
                </label>
              ))}
            </fieldset>
          ) : null,
        )}
        <button type="submit" className={`${button} bg-foreground text-background`}>{t("save")}</button>
      </form>

      <form action={unsubscribeAlertsAction.bind(null, token)} className="mt-8 border-t pt-6">
        <p className="text-sm text-muted-foreground">{t("unsubscribeHint")}</p>
        <button type="submit" className={`${button} mt-3 border`}>{t("unsubscribe")}</button>
      </form>

      <Link
        href={`/board/${encodeURIComponent(workspace.slug)}` as Route}
        className="mt-8 inline-flex min-h-11 items-center text-sm underline underline-offset-4"
      >
        {t("openBoard")}
      </Link>
    </main>
  );
}
