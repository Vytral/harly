import "server-only";

import { NextResponse, type NextRequest } from "next/server";

import { purgeExpiredDrafts } from "@/features/applications/drafts/server";
import { purgeCandidateLinks } from "@/features/candidate-links/service";
import { queueJobAlertDigests } from "@/features/job-alerts/digest";
import { purgeUnconfirmedSubscriptions } from "@/features/job-alerts/service";
import { notifyOverdueResponses } from "@/features/portal/response-overdue";
import { purgeOldSurveyResponses, sendDueSurveys } from "@/features/survey/service";
import { remindExpiringConsents } from "@/features/talent-consent/reminders";
import { createLogger } from "@/lib/logger";
import { authorizeCron } from "@/server/cron-auth";
import { startCronRun } from "@/server/cron-runs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CRON_KEY = "candidate-care";
const log = createLogger("candidate-care");

/** Each step on its own: one that fails leaves the rest running. */
const STEPS: Record<string, () => Promise<Record<string, number>>> = {
  drafts: async () => {
    const drafts = await purgeExpiredDrafts();
    return { draftsPurged: drafts.drafts, draftFilesDeleted: drafts.files };
  },
  responses: async () => ({ responsesOverdue: await notifyOverdueResponses() }),
  links: async () => ({ linksPurged: await purgeCandidateLinks() }),
  alerts: async () => ({ alertsPurged: await purgeUnconfirmedSubscriptions() }),
  digests: async () => ({ alertEmailsQueued: (await queueJobAlertDigests()).queued }),
  consents: async () => ({ consentReminders: await remindExpiringConsents() }),
  surveys: async () => ({ surveysQueued: await sendDueSurveys() }),
  answers: async () => ({ surveyAnswersPurged: await purgeOldSurveyResponses() }),
};

/** Follow-ups around candidates: passed response dates, old candidate links,
 * expired application drafts with their files, job alerts, talent consent
 * reminders and the survey. Each step claims what it works on. */
export async function POST(request: NextRequest) {
  const auth = await authorizeCron(request, CRON_KEY);
  if (!auth.ok) return auth.response;
  const run = startCronRun(CRON_KEY);
  try {
    const counters: Record<string, number> = {};
    const failed: string[] = [];
    for (const [name, step] of Object.entries(STEPS)) {
      try {
        Object.assign(counters, await step());
      } catch (error) {
        failed.push(name);
        log.error({ error, step: name }, "candidate care step failed");
      }
    }
    await run.finish(failed.length > 0 ? "failed" : "succeeded", { ...counters, stepsFailed: failed.length });
    return NextResponse.json({ ok: failed.length === 0, ...counters, failed }, { status: failed.length > 0 ? 500 : 200 });
  } finally {
    await auth.release();
  }
}
