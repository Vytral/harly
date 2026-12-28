import type { CandidateLink } from "@harly/db";

import {
  confirmSubscription,
  findSubscription,
  JOB_ALERT_LINK_PURPOSE,
  jobAlertsEnabled,
  workspaceOfAlerts,
} from "@/features/job-alerts/service";
import { createAlertToken } from "@/features/job-alerts/token";
import { getTranslations } from "@/i18n/server";

import { defineLinkPurpose } from "./define";

const preferences = (link: CandidateLink) =>
  `/job-alerts/${createAlertToken({ workspaceId: link.workspaceId, subscriptionId: link.data.subscriptionId! })}`;

/** The second opt-in of a job alert: nothing counts as subscribed until this POST. */
export default defineLinkPurpose({
  purpose: JOB_ALERT_LINK_PURPOSE,
  async describe(link, state) {
    const subscription = await findSubscription(link.workspaceId, link.data.subscriptionId);
    const workspace = await workspaceOfAlerts(link.workspaceId);
    if (!subscription || !workspace) return null;
    const t = await getTranslations("pages.candidateLinks.jobAlert");
    const values = { company: workspace.name };
    if (state === "valid") {
      return { title: t("validTitle"), body: t("validBody", values), note: t("validNote"), submit: t("submit") };
    }
    if (state === "used") {
      return {
        title: t("usedTitle"),
        body: t("usedBody", values),
        action: { href: preferences(link), label: t("manage") },
      };
    }
    return {
      title: t("expiredTitle"),
      body: t("expiredBody"),
      action: { href: `/board/${encodeURIComponent(workspace.slug)}`, label: t("openBoard") },
    };
  },
  async prepare(link) {
    return (await jobAlertsEnabled(link.workspaceId)) ? {} : null;
  },
  async redeem(tx, link) {
    if (!(await confirmSubscription(tx, link.workspaceId, link.data.subscriptionId!))) return null;
    return { redirectTo: `${preferences(link)}?confirmed=1` };
  },
});
