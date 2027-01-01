import type { Route } from "next";
import Link from "next/link";

import { formatShort } from "@/lib/date";

import { definePortalSection } from "./slot";

export const detailsSection = definePortalSection({
  id: "details",
  region: "aside",
  order: 10,
  Component: ({ context: { application, details, t, locale } }) => (
      <section className="rounded-2xl border border-hairline bg-card p-5">
        <h2 className="text-[13px] font-semibold uppercase tracking-wider text-soft-ink">{t("detailsHeading")}</h2>
        <dl className="mt-3 space-y-2.5 text-[13.5px]">
          <div className="flex justify-between gap-4">
            <dt className="text-soft-ink">{t("applied")}</dt>
            <dd className="text-right font-medium text-near-ink">{formatShort(application.appliedAt, locale)}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-soft-ink">{t("lastUpdate")}</dt>
            <dd className="text-right font-medium text-near-ink">{formatShort(application.updatedAt, locale)}</dd>
          </div>
          {details.map((detail) => (
            <div key={detail.label} className="flex justify-between gap-4">
              <dt className="text-soft-ink">{detail.label}</dt>
              <dd className="truncate text-right font-medium text-near-ink">{detail.value}</dd>
            </div>
          ))}
        </dl>
        {application.jobStatus === "open" ? (
          <Link
            href={`/portal/jobs/${application.jobId}` as Route}
            className="mt-4 inline-block text-[13px] font-medium text-near-ink underline-offset-2 hover:underline"
          >
            {t("viewJob")}
          </Link>
        ) : null}
      </section>
  ),
});
