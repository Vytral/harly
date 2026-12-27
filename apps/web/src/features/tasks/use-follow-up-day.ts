import { useLocale } from "next-intl";

/** A `YYYY-MM-DD` day as "Mon, 12 Jun", the same day in every time zone. */
export function useFollowUpDay() {
  const locale = useLocale();
  return (day: string) =>
    day
      ? new Intl.DateTimeFormat(locale, {
          weekday: "short",
          day: "numeric",
          month: "short",
          timeZone: "UTC",
        }).format(new Date(`${day}T00:00:00Z`))
      : "";
}
