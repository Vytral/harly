import { getTranslations } from "next-intl/server";

import { loadReviewPanel } from "@/features/portal/human-review";
import { PortalReviewRequest } from "@/features/portal/PortalReview";

import { definePortalSection } from "./slot";

/**
 * "How your application is reviewed", only where the workspace tells candidates
 * about AI. Nothing in it depends on where the application stands.
 */
export const reviewSection = definePortalSection({
  id: "review",
  region: "aside",
  order: 80,
  load: async ({ application, session, locale }) => {
    const panel = await loadReviewPanel(session, application.id);
    if (!panel) return null;
    const { notice, noticeWhenApplied, publicCriteria } = panel.disclosure;
    return {
      t: await getTranslations("features.portal.PortalReview"),
      notice: notice?.text ?? null,
      earlier: noticeWhenApplied && noticeWhenApplied.text !== notice?.text ? noticeWhenApplied.text : null,
      publicCriteria,
      requestedOn: panel.requestedAt
        ? new Intl.DateTimeFormat(locale, { dateStyle: "long" }).format(panel.requestedAt)
        : null,
    };
  },
  hasContent: (data) => data !== null,
  Component: ({ context: { application }, data }) => {
    if (!data) return null;
    const { t, notice, earlier, publicCriteria, requestedOn } = data;
    return (
      <section aria-labelledby="portal-review-title" className="space-y-3 rounded-2xl border border-hairline bg-card p-4">
        <h2 id="portal-review-title" className="text-[15px] font-semibold text-near-ink">
          {t("title")}
        </h2>
        {notice ? <p className="whitespace-pre-line break-words text-[13px] text-soft-ink">{notice}</p> : null}
        {earlier ? (
          <details className="text-[13px] text-soft-ink">
            <summary className="cursor-pointer rounded underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink">
              {t("whenApplied")}
            </summary>
            <p className="mt-1 whitespace-pre-line break-words">{earlier}</p>
          </details>
        ) : null}
        {publicCriteria.length > 0 ? (
          <div className="space-y-1 text-[13px]">
            <h3 className="font-medium text-near-ink">{t("criteria")}</h3>
            <ul className="list-disc space-y-0.5 ps-5 text-soft-ink">
              {publicCriteria.map((criterion, index) => (
                <li key={index} className="break-words">
                  {criterion.label}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <PortalReviewRequest applicationId={application.id} requestedOn={requestedOn} />
      </section>
    );
  },
});
