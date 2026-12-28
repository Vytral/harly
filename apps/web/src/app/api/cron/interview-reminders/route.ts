import { NextResponse, type NextRequest } from "next/server";

import { isDemoMode } from "@harly/config";

import {
  chaseInterviewFeedback,
  sendInterviewReminders,
} from "@/features/interviews/reminders";
import { revokeLeftoverInvitations } from "@/features/scheduling/closed";
import { expireInvitations, remindUnbookedInvitations } from "@/features/scheduling/upkeep";
import { pruneBusyCache } from "@/lib/calendar/feeds";
import { authorizeCron } from "@/server/cron-auth";
import { startCronRun } from "@/server/cron-runs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CRON_KEY = "interview-reminders";

/**
 * Interview follow-up, every few minutes: the 24 hour reminder to the
 * candidate and the interviewers, feedback requests for interviews that have
 * ended, the nudges for feedback that is overdue, and booking invitations
 * (expiry and reminders). Every step claims its
 * work in the database before it sends anything, so overlapping runs never
 * send twice.
 */
export async function POST(request: NextRequest) {
  const auth = await authorizeCron(request, CRON_KEY);
  if (!auth.ok) return auth.response;
  const run = startCronRun(CRON_KEY);

  try {
    // The public demo sends no mail and calls no provider.
    if (isDemoMode()) {
      await run.finish("succeeded", { skipped: 1 });
      return NextResponse.json({ ok: true, skipped: "demo" });
    }
    const now = new Date();
    const reminded = await sendInterviewReminders(now);
    const { feedbackRequests, nudged } = await chaseInterviewFeedback(now);
    const revoked = await revokeLeftoverInvitations();
    const expired = await expireInvitations({ now });
    const invitationsReminded = await remindUnbookedInvitations({ now });
    // Busy times read from private calendars are not kept longer than a day.
    await pruneBusyCache(now);
    const counters = { reminded, feedbackRequests, nudged, revoked, expired, invitationsReminded };
    await run.finish("succeeded", counters);
    return NextResponse.json({ ok: true, ...counters });
  } catch (error) {
    await run.finish("failed", {}, error);
    throw error;
  } finally {
    await auth.release();
  }
}
