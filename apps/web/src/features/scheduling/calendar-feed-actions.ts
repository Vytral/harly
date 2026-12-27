"use server";

import { assertNotDemo } from "@/features/demo/assert-not-demo";
import { getWorkspaceContext } from "@/features/workspaces/context";

import type { CalendarFeedResult, CalendarFeedCheck, CalendarFeedView } from "./calendar-feed-shared";
import {
  CalendarFeedFailure,
  checkCalendarFeed,
  removeCalendarFeed,
  saveCalendarFeed,
  testCalendarFeed,
  type CalendarFeedContext,
} from "./calendar-feeds";

async function run<T>(
  work: (ctx: CalendarFeedContext) => Promise<T>,
): Promise<CalendarFeedResult<T>> {
  assertNotDemo();
  const { organization, user } = await getWorkspaceContext();
  try {
    return { ok: true, data: await work({ workspaceId: organization.id, actorUserId: user.id }) };
  } catch (error) {
    if (error instanceof CalendarFeedFailure) return { ok: false, error: error.code };
    throw error;
  }
}

// The address travels as form data: `next dev` prints an action's plain arguments.
export async function testCalendarFeedAction(
  form: FormData,
): Promise<CalendarFeedResult<CalendarFeedCheck>> {
  return run((ctx) => testCalendarFeed(ctx, String(form.get("url"))));
}

export async function saveCalendarFeedAction(
  form: FormData,
): Promise<CalendarFeedResult<CalendarFeedCheck>> {
  return run((ctx) => saveCalendarFeed(ctx, String(form.get("url"))));
}

export async function checkCalendarFeedAction(): Promise<CalendarFeedResult<CalendarFeedCheck>> {
  return run(checkCalendarFeed);
}

export async function removeCalendarFeedAction(): Promise<CalendarFeedResult<CalendarFeedView>> {
  return run(removeCalendarFeed);
}
