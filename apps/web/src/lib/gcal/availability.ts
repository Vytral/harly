"use server";

import { getTranslations } from "@/i18n/server";

import { and, eq, isNull, lt, ne, sql } from "drizzle-orm";

import { db, interviews, jobs } from "@harly/db";
import { withoutInterval } from "@/lib/calendar/intervals";
import { getFreeBusy, type CalendarSubject } from "@/lib/calendar/port";
import { interviewIsMineSql } from "@/features/interviews/data";
import { jobScopeSql } from "@/features/search/scope";
import { resolveSearchActor } from "@/features/search/workspace-search";
import { requirePermission } from "@/features/workspaces/permissions-server";

/**
 * `checked`: Google answered. `unknown`: Google is connected but could not
 * answer for this calendar, so the caller must not treat the time as free.
 * `not_connected`: no Google Calendar to check.
 */
type GCalAvailability = "checked" | "unknown" | "not_connected";

type ConflictingInterview = {
  interviewId: string;
  title: string | null;
  scheduledAt: string;
  durationMins: number;
};

type AvailabilityResult = {
  gcalBusy: Array<{ start: string; end: string }>;
  gcalAvailability: GCalAvailability;
  /** Busy time on interviewers' own calendars: start and end only. */
  feedBusy: Array<{ interviewerId: string; start: string; end: string }>;
  /** Interviewers with a calendar that could not be read: their time is not known to be free. */
  feedUnchecked: string[];
  /** Scheduled Harly interviews that overlap for any of the interviewers. */
  internalConflicts: Array<ConflictingInterview & { interviewerId: string }>;
  /** Scheduled Harly interviews that overlap for the candidate: a double booking. */
  candidateConflicts: ConflictingInterview[];
  error?: string;
};

/**
 * Check availability from:
 * 1. Google Calendar free/busy of the connected workspace calendar.
 * 2. Each interviewer's own calendars: what the workspace Google or Microsoft
 *    connection may read of them, and their private calendar feed.
 * 3. Harly interviews that overlap for each interviewer (lead or panelist).
 * 4. Harly interviews that overlap for the candidate.
 *
 * Needs `interviews:manage`. Interviews on jobs outside the caller's scope are
 * not reported, so availability never reveals them.
 */
export async function checkAvailability(opts: {
  timeMin: Date;
  timeMax: Date;
  interviewerId?: string;
  /** The lead and panelists; combined with `interviewerId`. */
  interviewerIds?: string[];
  candidateId?: string;
  excludeInterviewId?: string;
}): Promise<AvailabilityResult> {
  try {
    await requirePermission("interviews:manage");
    const actor = await resolveSearchActor();
    const workspace = { id: actor.workspaceId };

    const interviewerIds = [
      ...new Set([...(opts.interviewerId ? [opts.interviewerId] : []), ...(opts.interviewerIds ?? [])]),
    ];

    // 1 and 2. The workspace calendar, and each interviewer's own.
    // A failing check does not block scheduling, but the caller must know the
    // time was not checked.
    const subjects: CalendarSubject[] = [
      { kind: "workspace" },
      ...interviewerIds.map((userId) => ({ kind: "member" as const, userId })),
    ];
    const calendars = await getFreeBusy({
      workspaceId: workspace.id,
      subjects,
      from: opts.timeMin,
      to: opts.timeMax,
    });
    // The interview being moved is on its people's calendars: not a conflict with itself.
    const moving = opts.excludeInterviewId
      ? (
          await db
            .select({
              id: interviews.id,
              scheduledAt: interviews.scheduledAt,
              durationMins: interviews.durationMins,
            })
            .from(interviews)
            .where(
              and(eq(interviews.workspaceId, workspace.id), eq(interviews.id, opts.excludeInterviewId)),
            )
        )[0]
      : undefined;
    const onMoving = new Set<string>();
    if (moving) {
      for (const interviewerId of interviewerIds) {
        const [mine] = await db
          .select({ id: interviews.id })
          .from(interviews)
          .where(and(eq(interviews.id, moving.id), interviewIsMineSql(interviewerId)));
        if (mine) onMoving.add(interviewerId);
      }
    }
    let gcalBusy: AvailabilityResult["gcalBusy"] = [];
    let gcalAvailability: GCalAvailability = "not_connected";
    const feedBusy: AvailabilityResult["feedBusy"] = [];
    const feedUnchecked: string[] = [];
    for (const calendar of calendars) {
      const own =
        moving && calendar.subject.kind === "member" && onMoving.has(calendar.subject.userId)
          ? {
              start: moving.scheduledAt,
              end: new Date(moving.scheduledAt.getTime() + moving.durationMins * 60_000),
            }
          : null;
      // What is left of a cut block may no longer touch the time asked about.
      const blocks = own
        ? withoutInterval(calendar.busy, own).filter((b) => b.end > opts.timeMin && b.start < opts.timeMax)
        : calendar.busy;
      const busy = blocks.map((block) => ({
        start: block.start.toISOString(),
        end: block.end.toISOString(),
      }));
      if (calendar.subject.kind === "workspace") {
        gcalBusy = busy;
        if (calendar.status !== "not_connected") {
          gcalAvailability = calendar.status === "unreadable" ? "unknown" : "checked";
        }
      } else {
        const interviewerId = calendar.subject.userId;
        if (calendar.status === "unreadable") feedUnchecked.push(interviewerId);
        feedBusy.push(...busy.map((block) => ({ interviewerId, ...block })));
      }
    }

    // 3 and 4. Overlapping Harly interviews, inside the caller's job scope.
    const overlapping = async (who: { interviewerId?: string; candidateId?: string }) => {
      if (!who.interviewerId && !who.candidateId) return [];
      const rows = await db
        .select({
          id: interviews.id,
          title: interviews.title,
          scheduledAt: interviews.scheduledAt,
          durationMins: interviews.durationMins,
        })
        .from(interviews)
        .innerJoin(jobs, and(eq(jobs.id, interviews.jobId), isNull(jobs.deletedAt)))
        .where(
          and(
            eq(interviews.workspaceId, workspace.id),
            eq(interviews.status, "scheduled"),
            who.interviewerId ? interviewIsMineSql(who.interviewerId) : undefined,
            who.candidateId ? eq(interviews.candidateId, who.candidateId) : undefined,
            opts.excludeInterviewId ? ne(interviews.id, opts.excludeInterviewId) : undefined,
            lt(interviews.scheduledAt, opts.timeMax),
            sql`${interviews.scheduledAt} + (${interviews.durationMins} * interval '1 minute') > ${opts.timeMin.toISOString()}`,
            jobScopeSql(actor),
          ),
        );
      return rows.map((iv) => ({
        interviewId: iv.id,
        title: iv.title,
        scheduledAt: iv.scheduledAt.toISOString(),
        durationMins: iv.durationMins,
      }));
    };

    const internalConflicts: AvailabilityResult["internalConflicts"] = [];
    for (const interviewerId of interviewerIds) {
      for (const conflict of await overlapping({ interviewerId })) {
        internalConflicts.push({ ...conflict, interviewerId });
      }
    }
    const candidateConflicts = opts.candidateId
      ? await overlapping({ candidateId: opts.candidateId })
      : [];

    return {
      gcalBusy,
      gcalAvailability,
      feedBusy,
      feedUnchecked,
      internalConflicts,
      candidateConflicts,
    };
  } catch {
    const t = await getTranslations("server.gcal.availability");
    return {
      gcalBusy: [],
      gcalAvailability: "unknown",
      feedBusy: [],
      feedUnchecked: [],
      internalConflicts: [],
      candidateConflicts: [],
      error: t("checkFailed"),
    };
  }
}
