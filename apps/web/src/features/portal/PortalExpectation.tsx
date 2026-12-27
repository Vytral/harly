"use client";

import { useSyncExternalStore } from "react";
import { useLocale, useTranslations } from "next-intl";

import { isValidTimeZone } from "@/lib/email/interview-time";
import { cn } from "@/lib/utils";

import { calendarDay, expectedBy } from "./expectations";

const noSubscription = () => () => {};
const browserTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/**
 * "What happens next" and "when you'll hear", each only when there is
 * something configured to say. Dates are in the viewer's time zone; the server
 * renders with the stored one first.
 */
export function PortalExpectation({
  nextStep,
  days,
  enteredAt,
  timeZone,
  now,
  company,
  className,
}: {
  nextStep: string | null;
  days: number | null;
  enteredAt: Date | null;
  timeZone?: string | null;
  now: Date;
  company: string;
  className?: string;
}) {
  const t = useTranslations("portal.expectation");
  const locale = useLocale();
  const stored = isValidTimeZone(timeZone) ? timeZone : "UTC";
  const zone = useSyncExternalStore(noSubscription, browserTimeZone, () => stored);

  const when = days !== null && enteredAt ? expectedBy({ enteredAt, days, now, timeZone: zone }) : null;
  if (!nextStep && !when) return null;
  const date = when
    ? new Intl.DateTimeFormat(locale, {
        weekday: "short",
        day: "numeric",
        month: "short",
        ...(when.by.slice(0, 4) === calendarDay(now, zone).slice(0, 4) ? {} : { year: "numeric" }),
        // A calendar date, not a moment: formatted in the zone it was built in.
        timeZone: "UTC",
      }).format(new Date(`${when.by}T00:00:00Z`))
    : null;

  return (
    <dl className={cn("space-y-3 text-body", className)}>
      {nextStep ? (
        <div>
          <dt className="text-caption font-semibold text-near-ink">{t("nextHeading")}</dt>
          <dd className="mt-0.5 max-w-2xl whitespace-pre-line break-words text-soft-ink">{nextStep}</dd>
        </div>
      ) : null}
      {when ? (
        <div>
          <dt className="text-caption font-semibold text-near-ink">{t("whenHeading")}</dt>
          <dd className="mt-0.5 max-w-2xl text-soft-ink">
            {when.overdue ? t("stillOpen") : t("expectBy", { company, days: days!, date: date! })}
          </dd>
        </div>
      ) : null}
    </dl>
  );
}
