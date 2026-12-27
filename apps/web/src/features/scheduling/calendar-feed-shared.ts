/** Client-safe shapes of the calendar feed section. The address is in none of them. */

import type { FeedProblem } from "@/lib/calendar/feeds";

export type CalendarFeedError = FeedProblem | "forbidden" | "rate_limited" | "not_found";

export type CalendarFeedView = {
  /** False where the server cannot fetch private addresses safely. */
  supported: boolean;
  feed: { lastOkAt: string | null; problem: FeedProblem | null } | null;
};

/** `blocks`: busy times in the next two weeks. */
export type CalendarFeedCheck = { view: CalendarFeedView; blocks: number };

export type CalendarFeedResult<T> = { ok: true; data: T } | { ok: false; error: CalendarFeedError };
