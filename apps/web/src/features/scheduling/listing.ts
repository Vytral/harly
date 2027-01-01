import "server-only";

import { and, eq, gte, lt, ne } from "drizzle-orm";

import { db, interviews, workspaceSettings, type TimeSlot } from "@harly/db";

import { normalizeTimeZone } from "@/features/reports/window";

import { loadSlotPeople, type LoadedSlotPeople } from "./availability";
import { bookingWindow, type BookingRules } from "./rules";
import type { SlotInput } from "./slots";
import { loadRange } from "./time";

type Database = Pick<typeof db, "select">;

export function panelOf(rules: Pick<BookingRules, "groups">): string[] {
  return [...new Set(rules.groups.flatMap((group) => group.userIds))];
}

export function everyoneOn(rules: Pick<BookingRules, "groups">): string[] {
  return [...new Set(rules.groups.flatMap((group) => [...group.userIds, ...group.observerIds]))];
}

/**
 * The slot engine input for one candidate and one set of rules. The page, the
 * recruiter's preview and the re-check inside a booking all build it here, so
 * they cannot disagree. It checks no permission.
 */
export async function slotInputFor(input: {
  workspaceId: string;
  candidateId: string;
  rules: BookingRules;
  now: Date;
  excludeInterviewId?: string;
  invitationId?: string;
  database?: Database;
}): Promise<{ input: SlotInput; sources: LoadedSlotPeople["sources"] }> {
  const database = input.database ?? db;
  const { workspaceId, rules } = input;
  const window = bookingWindow(rules, input.now);
  const range = loadRange(window);
  const [{ people, sources }, candidate, [settings]] = await Promise.all([
    loadSlotPeople({
      workspaceId,
      userIds: panelOf(rules),
      window,
      excludeInterviewId: input.excludeInterviewId,
      excludeInvitationId: input.invitationId,
      database: input.database,
    }),
    database
      .select({ startsAt: interviews.scheduledAt, durationMins: interviews.durationMins })
      .from(interviews)
      .where(
        and(
          eq(interviews.workspaceId, workspaceId),
          eq(interviews.candidateId, input.candidateId),
          eq(interviews.status, "scheduled"),
          gte(interviews.scheduledAt, range.from),
          lt(interviews.scheduledAt, range.to),
          input.excludeInterviewId ? ne(interviews.id, input.excludeInterviewId) : undefined,
        ),
      ),
    database
      .select({ timeZone: workspaceSettings.timezone })
      .from(workspaceSettings)
      .where(eq(workspaceSettings.organizationId, workspaceId)),
  ]);
  return {
    sources,
    input: {
      window,
      segments: [rules],
      stepMins: rules.stepMins,
      gridTimeZone: normalizeTimeZone(settings?.timeZone),
      calendarPolicy: rules.calendarOutagePolicy,
      people,
      candidateBusy: candidate.map((row) => ({
        start: row.startsAt,
        end: new Date(row.startsAt.getTime() + row.durationMins * 60_000),
      })),
    },
  };
}

/** "Only offer specific times": null offers every free one. */
export function isOffered(offered: TimeSlot[] | null | undefined, startsAt: Date): boolean {
  return !offered?.length || offered.some((slot) => Date.parse(slot.start) === startsAt.getTime());
}
