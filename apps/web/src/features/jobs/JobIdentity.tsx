import { useFormatter, useTranslations } from "next-intl";

import { cn } from "@/lib/utils";

/**
 * Job title + "Department · Location" line for list rows. No row icon: the
 * same briefcase on every row carried no information (DESIGN.md, Icons).
 */
export function JobIdentity({
  title,
  department,
  location,
  deletedAt,
  muted = false,
}: {
  title: string;
  department: string | null;
  location: string | null;
  deletedAt?: Date | null;
  muted?: boolean;
}) {
  const t = useTranslations("jobs.identity");
  const format = useFormatter();
  const place = [department, location].filter(Boolean).join(" · ");
  return (
    <span className="block min-w-0">
      <span
        className={cn(
          "block truncate text-body font-medium",
          muted ? "text-soft-ink" : "text-near-ink group-hover:underline group-hover:underline-offset-4",
        )}
      >
        {title}
      </span>
      <span className="mt-0.5 block truncate text-caption text-soft-ink">
        {deletedAt ? t("deleted", { time: format.relativeTime(deletedAt) }) : place || t("noLocation")}
      </span>
    </span>
  );
}
