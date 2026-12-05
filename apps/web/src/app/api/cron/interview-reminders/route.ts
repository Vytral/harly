import { NextResponse, type NextRequest } from "next/server";

import { isDemoMode } from "@harly/config";

import {
  chaseInterviewFeedback,
  sendInterviewReminders,
} from "@/features/interviews/reminders";
import { authorizeCron } from "@/server/cron-auth";
import { startCronRun } from "@/server/cron-runs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CRON_KEY = "interview-reminders";

/**
 * Interview follow-up, every few minutes: the 24 hour reminder to the
 * candidate and the interviewers, feedback requests for interviews that have
 * ended, and the nudges for feedback that is overdue. Every step claims its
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
    const counters = { reminded, feedbackRequests, nudged };
    await run.finish("succeeded", counters);
    return NextResponse.json({ ok: true, ...counters });
  } catch (error) {
    await run.finish("failed", {}, error);
    throw error;
  } finally {
    await auth.release();
  }
}
