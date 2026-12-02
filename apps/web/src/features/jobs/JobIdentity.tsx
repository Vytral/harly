import { useFormatter, useTranslations } from "next-intl";

import { cn } from "@/lib/utils";

/**
 * Job title plus one quiet meta line (department · location · workplace ·
 * type, from `jobMeta`) for list rows. No row icon: the same briefcase on
 * every row carried no information (DESIGN.md, Icons). A trashed job leads
 * its meta line with when it was deleted.
 */
export function JobIdentity({
  title,
  meta,
  deletedAt,
  muted = false,
}: {
  title: string;
  meta: string[];
  deletedAt?: Date | null;
  muted?: boolean;
}) {
  const t = useTranslations("jobs.identity");
  const format = useFormatter();
  const parts = deletedAt ? [t("deleted", { time: format.relativeTime(deletedAt) }), ...meta] : meta;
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
      <span className="mt-0.5 block truncate text-caption text-soft-ink" title={parts.join(" · ")}>
        {parts.join(" · ")}
      </span>
    </span>
  );
}
