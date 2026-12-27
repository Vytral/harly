import { interviewTypeTitle } from "@/features/interviews/shared";
import { PortalInterviewItem } from "@/features/portal/PortalInterviewItem";
import { interviewIsUpcoming } from "@/features/portal/tasks";

import { definePortalSection } from "./slot";

export const interviewsSection = definePortalSection({
  id: "interviews",
  region: "main",
  order: 30,
  Component: ({ context: { interviews, status, company, now, t, tInterviews } }) => {
    const upcomingInterviews = interviews.filter((i) => interviewIsUpcoming(i, now));
    const pastInterviews = interviews.filter((i) => !interviewIsUpcoming(i, now));
    const toItem = (iv: (typeof interviews)[number]) => ({ ...iv, title: iv.title ?? interviewTypeTitle(tInterviews, iv.type) });
    return (
      <section aria-labelledby="interviews-title" className="space-y-3">
        <h2 id="interviews-title" className="text-[17px] font-semibold text-near-ink">
          {t("interviewsHeading")}
        </h2>
        {upcomingInterviews.length === 0 && pastInterviews.length === 0 ? (
          <p className="rounded-2xl border border-dashed border-hairline px-5 py-6 text-[13.5px] leading-5 text-soft-ink">
            {status === "active" ? t("noUpcoming", { company }) : t("noInterviews")}
          </p>
        ) : (
          <div className="space-y-2.5">
            {upcomingInterviews.map((iv) => (
              <PortalInterviewItem key={iv.id} interview={toItem(iv)} orgName={company} />
            ))}
            {pastInterviews.length > 0 ? (
              <>
                {upcomingInterviews.length > 0 ? (
                  <p className="pt-2 text-[12px] font-semibold uppercase tracking-wider text-soft-ink">
                    {pastInterviews.some((iv) => iv.status === "canceled") ? t("earlierAndCanceled") : t("earlier")}
                  </p>
                ) : null}
                {pastInterviews.map((iv) => (
                  <PortalInterviewItem key={iv.id} interview={toItem(iv)} orgName={company} variant="past" />
                ))}
              </>
            ) : null}
          </div>
        )}
      </section>
    );
  },
});
