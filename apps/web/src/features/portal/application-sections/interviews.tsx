import { interviewTypeTitle } from "@/features/interviews/shared";
import { PortalInterviewItem } from "@/features/portal/PortalInterviewItem";
import { PortalInvitationCard } from "@/features/portal/PortalSelfScheduling";
import { interviewIsUpcoming, selfServiceFor } from "@/features/portal/tasks";
import { listPortalBookings, loadPortalInvitation } from "@/features/scheduling/portal";

import { definePortalSection } from "./slot";

export const interviewsSection = definePortalSection({
  id: "interviews",
  region: "main",
  order: 30,
  load: async ({ application, session, now }) => {
    const bookings = await listPortalBookings(session, [application.id], now);
    const open = await Promise.all(
      bookings
        .filter((booking) => booking.state === "open")
        .map(async ({ invitationId }) => ({ invitationId, view: await loadPortalInvitation(session, invitationId) })),
    );
    return { bookings, open };
  },
  Component: ({ context: { interviews, status, company, now, t, tInterviews }, data: { bookings, open } }) => {
    const upcomingInterviews = interviews.filter((i) => interviewIsUpcoming(i, now));
    const pastInterviews = interviews.filter((i) => !interviewIsUpcoming(i, now));
    const toItem = (iv: (typeof interviews)[number]) => ({
      ...iv,
      title: iv.title ?? interviewTypeTitle(tInterviews, iv.type),
      selfService: selfServiceFor(iv.id, bookings),
    });
    return (
      <section aria-labelledby="interviews-title" className="space-y-3">
        {/* Focusable: where the keyboard lands after a time is chosen. */}
        <h2 id="interviews-title" tabIndex={-1} className="text-[17px] font-semibold text-near-ink">
          {t("interviewsHeading")}
        </h2>
        {open.length > 0 ? (
          <div id="interview-times" className="scroll-mt-20 space-y-2.5">
            {open.map(({ invitationId, view }) => (
              <PortalInvitationCard key={invitationId} invitationId={invitationId} view={view} />
            ))}
          </div>
        ) : null}
        {upcomingInterviews.length === 0 && pastInterviews.length === 0 ? (
          open.length > 0 ? null : (
          <p className="rounded-2xl border border-dashed border-hairline px-5 py-6 text-[13.5px] leading-5 text-soft-ink">
            {status === "active" ? t("noUpcoming", { company }) : t("noInterviews")}
          </p>
          )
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
