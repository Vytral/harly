import Link from "next/link";
import { getTranslations } from "next-intl/server";

/** Calendar or pending invitations, for people who manage interviews. */
export async function CalendarTabs({ active, count }: { active: "calendar" | "invitations"; count: number }) {
  const t = await getTranslations("features.scheduling.invitations");
  const tabs = [
    { id: "calendar", href: "/dashboard/calendars", label: t("calendarTab") },
    { id: "invitations", href: "/dashboard/calendars?tab=invitations", label: t("tab", { count }) },
  ] as const;
  return (
    <nav aria-label={t("tabsLabel")} className="mb-4 flex flex-wrap gap-1">
      {tabs.map((tab) => (
        <Link
          key={tab.id}
          href={tab.href}
          aria-current={tab.id === active ? "page" : undefined}
          className="rounded-full px-3 py-1.5 text-[13px] font-medium text-soft-ink hover:text-near-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:bg-card aria-[current=page]:text-near-ink aria-[current=page]:shadow-sm"
        >
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}
