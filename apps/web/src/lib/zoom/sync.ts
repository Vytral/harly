import { and, eq, exists, isNull } from "drizzle-orm";

import { candidates, db, interviews } from "@harly/db";

import { createMeeting, deleteMeeting, findMeetingByTrackingField } from "./client";
import { safeErrorFields } from "@/features/integrations/health/model";
import { createLogger } from "@/lib/logger";

const log = createLogger("zoom");

function formatZoomDateTime(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, "");
}

const HARLY_TRACKING_FIELD = "harly_interview_effect";

function zoomSyncMarker(interviewId: string, operation: string): string {
  return `${operation}:${interviewId}`;
}

async function persistZoomMeeting(
  workspaceId: string,
  interviewId: string,
  result: { id: number; join_url: string },
): Promise<boolean> {
  const rows = await db
    .update(interviews)
    .set({
      meetLink: result.join_url,
      zoomMeetingId: String(result.id),
    })
    .where(
      and(
        eq(interviews.id, interviewId),
        eq(interviews.workspaceId, workspaceId),
        activeCandidateForInterview(workspaceId),
      ),
    )
    .returning({ id: interviews.id });
  return rows.length > 0;
}

type SyncInterviewToZoomParams = {
  workspaceId: string;
  interviewId: string;
  summary: string;
  start: Date;
  durationMins: number;
};

export async function syncInterviewToZoom(params: SyncInterviewToZoomParams) {
  try {
    if (!(await hasActiveInterview(params.workspaceId, params.interviewId))) {
      return null;
    }

    const marker = zoomSyncMarker(
      params.interviewId,
      `create:${params.start.getTime()}:${params.durationMins}`,
    );
    let result: { id: number; join_url: string };
    try {
      result = await createMeeting(params.workspaceId, {
        topic: params.summary,
        tracking_fields: [
          { field: HARLY_TRACKING_FIELD, value: marker, visible: false },
        ],
        type: 2,
        start_time: formatZoomDateTime(params.start),
        duration: params.durationMins,
      });
    } catch (error) {
      // The provider may have committed before the response was lost. Recover
      // only an exact Harly marker; never guess from title or start time.
      const recovered = await findMeetingByTrackingField(
        params.workspaceId,
        HARLY_TRACKING_FIELD,
        marker,
      ).catch((lookupError) => {
        log.error(safeErrorFields(lookupError), "Failed to reconcile ambiguous meeting create");
        return null;
      });
      if (!recovered) throw error;
      result = recovered;
    }

    if (!(await persistZoomMeeting(params.workspaceId, params.interviewId, result))) {
      // The candidate or the interview went away meanwhile: nothing would ever cancel it.
      await deleteMeeting(params.workspaceId, String(result.id));
      return null;
    }

    return { joinUrl: result.join_url, meetingId: String(result.id) };
  } catch (error) {
    log.error(safeErrorFields(error), "Failed to create meeting");
    return null;
  }
}

type CancelInterviewZoomParams = {
  workspaceId: string;
  interviewId: string;
  zoomMeetingId: string;
};

export type InterviewMeetingReplacementResult =
  | { ok: true; joinUrl: string; meetingId: string }
  | { ok: false; reason: "inactive" | "create_failed" | "persist_failed" | "old_meeting_not_deleted" };

function activeCandidateForInterview(workspaceId: string) {
  return exists(
    db
      .select({ id: candidates.id })
      .from(candidates)
      .where(
        and(
          eq(candidates.id, interviews.candidateId),
          eq(candidates.workspaceId, workspaceId),
          isNull(candidates.deletedAt),
        ),
      ),
  );
}

async function hasActiveInterview(workspaceId: string, interviewId: string) {
  const [interview] = await db
    .select({ id: interviews.id })
    .from(interviews)
    .where(
      and(
        eq(interviews.id, interviewId),
        eq(interviews.workspaceId, workspaceId),
        activeCandidateForInterview(workspaceId),
      ),
    )
    .limit(1);
  return Boolean(interview);
}

/**
 * Whatever the state of the candidate: a person in the trash, on their way to
 * being deleted for good, must not keep a meeting that anybody can join.
 */
export async function cancelInterviewZoomMeeting(params: CancelInterviewZoomParams) {
  try {
    await deleteMeeting(params.workspaceId, params.zoomMeetingId).catch((error: unknown) => {
      // Already deleted in Zoom: there is nothing left to cancel.
      if ((error as { status?: unknown } | null)?.status !== 404) throw error;
    });

    await db
      .update(interviews)
      .set({ zoomMeetingId: null })
      .where(
        and(
          eq(interviews.id, params.interviewId),
          eq(interviews.workspaceId, params.workspaceId),
        ),
      );
    return true;
  } catch (error) {
    log.error(safeErrorFields(error), "Failed to cancel meeting");
    return false;
  }
}

/**
 * Replace a Zoom meeting without creating a window where Harly points at a
 * dead meeting. The new meeting is persisted first, then the old remote
 * meeting is deleted. If deletion fails, the old row is restored while the
 * replacement is cleaned up.
 */
export async function replaceInterviewToZoom(params: {
  workspaceId: string;
  interviewId: string;
  previousMeetingId: string;
  previousMeetLink: string | null;
  summary: string;
  start: Date;
  durationMins: number;
}): Promise<InterviewMeetingReplacementResult> {
  if (!(await hasActiveInterview(params.workspaceId, params.interviewId))) {
    return { ok: false, reason: "inactive" };
  }

  const marker = zoomSyncMarker(
    params.interviewId,
    `replace:${params.start.getTime()}:${params.durationMins}`,
  );
  let replacement: Awaited<ReturnType<typeof createMeeting>>;
  try {
    replacement = await createMeeting(params.workspaceId, {
      topic: params.summary,
      tracking_fields: [
        {
          field: HARLY_TRACKING_FIELD,
          value: marker,
          visible: false,
        },
      ],
      type: 2,
      start_time: formatZoomDateTime(params.start),
      duration: params.durationMins,
    });
  } catch (error) {
    log.error(safeErrorFields(error), "Failed to create replacement meeting");
    // Zoom may have made it before the answer was lost: use that one, or a
    // retry would leave it behind and make another.
    const recovered = await findMeetingByTrackingField(
      params.workspaceId,
      HARLY_TRACKING_FIELD,
      marker,
    ).catch((lookupError) => {
      log.error(safeErrorFields(lookupError), "Failed to reconcile ambiguous meeting replacement");
      return null;
    });
    if (!recovered || String(recovered.id) === params.previousMeetingId) {
      return { ok: false, reason: "create_failed" };
    }
    replacement = recovered;
  }

  const replacementId = String(replacement.id);
  let persisted = false;
  try {
    const rows = await db
      .update(interviews)
      .set({
        meetLink: replacement.join_url,
        zoomMeetingId: replacementId,
      })
      .where(
        and(
          eq(interviews.id, params.interviewId),
          eq(interviews.workspaceId, params.workspaceId),
          eq(interviews.zoomMeetingId, params.previousMeetingId),
          activeCandidateForInterview(params.workspaceId),
        ),
      )
      .returning({ id: interviews.id });
    persisted = rows.length > 0;
  } catch (error) {
    log.error(safeErrorFields(error), "Failed to persist replacement meeting");
  }

  if (!persisted) {
    await deleteMeeting(params.workspaceId, replacementId).catch((error) =>
      log.error(safeErrorFields(error), "Failed to clean up unpersisted replacement"),
    );
    return { ok: false, reason: "persist_failed" };
  }

  try {
    await deleteMeeting(params.workspaceId, params.previousMeetingId);
    return {
      ok: true,
      joinUrl: replacement.join_url,
      meetingId: replacementId,
    };
  } catch (error) {
    log.error(safeErrorFields(error), "Failed to delete previous meeting");
    try {
      const restored = await db
        .update(interviews)
        .set({
          meetLink: params.previousMeetLink,
          zoomMeetingId: params.previousMeetingId,
        })
        .where(
          and(
            eq(interviews.id, params.interviewId),
            eq(interviews.workspaceId, params.workspaceId),
            eq(interviews.zoomMeetingId, replacementId),
          ),
        )
        .returning({ id: interviews.id });
      if (restored.length > 0) {
        await deleteMeeting(params.workspaceId, replacementId).catch((cleanupError) =>
          log.error(safeErrorFields(cleanupError), "Failed to clean up replacement meeting"),
        );
      }
    } catch (restoreError) {
      // Keep the valid replacement referenced if restoration itself fails.
      log.error(safeErrorFields(restoreError), "Failed to restore previous meeting");
    }
    return { ok: false, reason: "old_meeting_not_deleted" };
  }
}
