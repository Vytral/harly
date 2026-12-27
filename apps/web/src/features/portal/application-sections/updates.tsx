import { interviewTypeTitle } from "@/features/interviews/shared";
import { PortalActivityTimeline, type ActivityItem } from "@/features/portal/PortalActivityTimeline";

import { definePortalSection } from "./slot";
import type { PortalApplicationContext } from "./types";

function synthesizeActivities({ application: app, statusChangedAt, interviews, t, tInterviews }: PortalApplicationContext): ActivityItem[] {
  const items: ActivityItem[] = [];
  items.push({
    id: `${app.id}-applied`,
    type: "applied",
    label: t("activityApplied"),
    timestamp: app.appliedAt,
  });
  for (const iv of interviews) {
    const title = iv.title ?? interviewTypeTitle(tInterviews, iv.type);
    items.push({
      id: `${iv.id}-sched`,
      type: "interview_scheduled",
      label: t("activityInterviewScheduled", { title }),
      timestamp: iv.bookedAt,
    });
    if (iv.completedAt) {
      items.push({
        id: `${iv.id}-done`,
        type: "interview_completed",
        label: t("activityInterviewCompleted", { title }),
        timestamp: iv.completedAt,
      });
    }
    if (iv.canceledAt) {
      items.push({
        id: `${iv.id}-canceled`,
        type: "interview_canceled",
        label: t("activityInterviewCanceled", { title }),
        timestamp: iv.canceledAt,
      });
    }
  }
  if (app.status === "hired") {
    items.push({
      id: `${app.id}-hired`,
      type: "offer",
      label: t("activityOffer"),
      timestamp: statusChangedAt,
    });
  }
  if (app.status === "rejected") {
    items.push({
      id: `${app.id}-rejected`,
      type: "rejected",
      label: t("activityRejected"),
      timestamp: statusChangedAt,
    });
  }
  return items.sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime());
}

export const updatesSection = definePortalSection({
  id: "updates",
  region: "aside",
  order: 20,
  Component: ({ context }) => {
    const activities = synthesizeActivities(context);
    return activities.length > 0 ? (
      <section className="rounded-2xl border border-hairline bg-card p-5">
        <h2 className="mb-4 text-[13px] font-semibold uppercase tracking-wider text-soft-ink">{context.t("latestUpdates")}</h2>
        <PortalActivityTimeline activities={activities} />
      </section>
    ) : null;
  },
});
