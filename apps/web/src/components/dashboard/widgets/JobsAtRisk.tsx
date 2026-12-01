import Link from "next/link";
import { useTranslations } from "next-intl";
import type { Route } from "next";
import { TriangleAlert } from "lucide-react";

import type { RiskJob } from "@/features/dashboard/widgets";
import { Tile, TileLink } from "./primitives";
import { StatusPill } from "@/components/ui/status-pill";
import { CardHeader } from "@/components/ui/card";

const severityVariant: Record<
  RiskJob["severity"],
  "danger" | "warning"
> = {
  critical: "danger",
  danger: "danger",
  warning: "warning",
};

/**
 * Open jobs whose pipeline needs attention, most severe first. Home only
 * renders the card when at least one job is at risk.
 */
export function JobsAtRisk({
  jobs,
  className,
}: {
  jobs: RiskJob[];
  className?: string;
}) {
  const t = useTranslations("shell.jobsAtRisk");
  return (
    <Tile className={className}>
      <CardHeader className="pt-5"
        icon={TriangleAlert}
        title={t("title")}
        action={<TileLink href="/dashboard/jobs">{t("viewAll")}</TileLink>}
      />
      <div className="flex flex-1 flex-col px-2 pb-3 pt-3">
        <ul className="flex flex-col gap-0.5">
          {jobs.map((job) => (
            <li key={job.id}>
              <Link
                href={`/dashboard/jobs/${job.id}` as Route}
                className="flex items-center gap-3 rounded-[var(--radius-md)] px-3 py-2.5 transition-colors hover:bg-row-wash focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-body font-medium text-near-ink">{job.title}</p>
                  <p className="truncate text-caption text-soft-ink">{t(job.reasonCode)}</p>
                </div>
                <StatusPill tone={severityVariant[job.severity]} className="shrink-0">
                  {t(job.severity)}
                </StatusPill>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </Tile>
  );
}
