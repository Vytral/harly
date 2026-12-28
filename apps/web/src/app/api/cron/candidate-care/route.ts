import "server-only";

import { NextResponse, type NextRequest } from "next/server";

import { purgeExpiredDrafts } from "@/features/applications/drafts/server";
import { purgeCandidateLinks } from "@/features/candidate-links/service";
import { queueJobAlertDigests } from "@/features/job-alerts/digest";
import { purgeUnconfirmedSubscriptions } from "@/features/job-alerts/service";
import { notifyOverdueResponses } from "@/features/portal/response-overdue";
import { authorizeCron } from "@/server/cron-auth";
import { startCronRun } from "@/server/cron-runs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CRON_KEY = "candidate-care";

/** Follow-ups around candidates: passed response dates, old candidate links
 * expired application drafts with their files, unconfirmed job alerts and the
 * weekly job alert emails. */
export async function POST(request: NextRequest) {
  const auth = await authorizeCron(request, CRON_KEY);
  if (!auth.ok) return auth.response;
  const run = startCronRun(CRON_KEY);
  try {
    const drafts = await purgeExpiredDrafts();
    const counters = {
      draftsPurged: drafts.drafts,
      draftFilesDeleted: drafts.files,
      responsesOverdue: await notifyOverdueResponses(),
      linksPurged: await purgeCandidateLinks(),
      alertsPurged: await purgeUnconfirmedSubscriptions(),
      alertEmailsQueued: (await queueJobAlertDigests()).queued,
    };
    await run.finish("succeeded", counters);
    return NextResponse.json({ ok: true, ...counters });
  } catch (error) {
    await run.finish("failed", {}, error);
    throw error;
  } finally {
    await auth.release();
  }
}
