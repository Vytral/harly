import { translatorFor } from "@/i18n/translator";

export function formatOfferDate(
  value: Date | null,
  locale: string,
): string | undefined {
  return value
    ? new Intl.DateTimeFormat(locale, {
        year: "numeric",
        month: "long",
        day: "numeric",
      }).format(value)
    : undefined;
}

export function formatOfferSalary(
  amount: number | null,
  currency: string | null,
  period: "annual" | "monthly" | null,
  locale: string,
): string | undefined {
  if (!amount) return undefined;
  let money: string;
  try {
    money = new Intl.NumberFormat(locale, {
      style: "currency",
      currency: currency || "USD",
      maximumFractionDigits: 0,
    }).format(amount);
  } catch {
    money = `${amount.toLocaleString(locale)} ${currency ?? ""}`.trim();
  }
  const periodLabel = translatorFor(
    locale,
    "labels.emailOutbox.salaryPeriod",
  )(period === "monthly" ? "monthly" : "annual");
  return `${money} ${periodLabel}`;
}
