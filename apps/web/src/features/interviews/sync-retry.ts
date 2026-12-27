import "server-only";

import { randomUUID } from "node:crypto";
import { getTranslations } from "@/i18n/server";
import { and, eq, isNull } from "drizzle-orm";
import type { InterviewSyncProvider } from "@/lib/interviews/sync-ledger";

import {
  candidates,
  db,
  interviewSyncs,
  interviews,
  jobs,
  organization,
} from "@harly/db";

import {
  gcalEventIdForInterview,
  syncInterviewToGCal,
  updateInterviewGCalEvent,
} from "@/lib/gcal/sync";
import {
  replaceInterviewToTeams,
  syncInterviewToTeams,
} from "@/lib/outlook/teams-sync";
import { replaceInterviewToZoom, syncInterviewToZoom } from "@/lib/zoom/sync";
import { syncInterviewToJitsi } from "@/lib/jitsi/sync";
import {
  abandonInterviewSync,
  claimInterviewSync,
  trackInterviewSync,
} from "@/lib/interviews/sync-ledger";
import { getWorkspaceGCalConfig } from "@/lib/gcal/config";
import { getWorkspaceOutlookConfig } from "@/lib/outlook/config";
import { getZoomToken } from "@/lib/zoom/config";
import { getWorkspaceJitsiConfig } from "@/lib/jitsi/config";
import { createLogger } from "@/lib/logger";
import { interviewTypeTitle } from "@/features/interviews/shared";
import { resolveInterviewZone } from "@/features/interviews/email-queue";
import { loadInterviewAttendeeEmails } from "@/features/interviews/participants";
import { queueReplacedLinkEmail } from "@/features/interviews/link-email";

const log = createLogger("interview-sync-actions");

const PROVIDER_LABEL: Record<string, string> = {
  google_calendar: "Google Calendar",
  zoom: "Zoom",
  microsoft_teams: "Microsoft Teams",
  jitsi: "Jitsi",
};

async function isProviderConnected(
  workspaceId: string,
  provider: InterviewSyncProvider,
): Promise<boolean> {
  switch (provider) {
    case "google_calendar":
      return Boolean(await getWorkspaceGCalConfig(workspaceId));
    case "zoom":
      return Boolean(await getZoomToken(workspaceId));
    case "microsoft_teams":
      return Boolean(await getWorkspaceOutlookConfig(workspaceId));
    case "jitsi":
      return Boolean(await getWorkspaceJitsiConfig(workspaceId));
  }
}

/**
 * Why a ledger row must not be retried any more, or null when it may run.
 * Creating or moving a meeting for an interview that was canceled, completed
 * or already happened would put a ghost event on someone's calendar.
 */
export function syncAbandonReason(input: {
  operation: "upsert" | "cancel";
  interviewStatus: string;
  scheduledAt: Date;
  now?: Date;
}): string | null {
  if (input.operation === "cancel") return null;
  if (input.interviewStatus !== "scheduled") {
    return "The interview is no longer scheduled.";
  }
  if (input.scheduledAt.getTime() < (input.now ?? new Date()).getTime()) {
    return "The interview time has already passed.";
  }
  return null;
}

/**
 * Trusted server-side retry seam (cron workers, workflow nodes, the interview
 * service). Callers must provide workspace scope. This lives outside the
 * "use server" module on purpose: a Server Action export is a public endpoint,
 * and this function takes a caller-supplied workspaceId.
 */
export async function retryInterviewSyncForWorkspace(input: {
  workspaceId: string;
  syncId: string;
  /** Existing claim owner when invoked by the cron worker. */
  workerId?: string;
  database?: typeof db;
}): Promise<{ success: boolean; error?: string; warning?: string }> {
  const t = await getTranslations("server.interviews.syncRetry");
  const tl = await getTranslations("labels.interviews");
  try {
    const database = input.database ?? db;
    const workspace = { id: input.workspaceId };

    const [row] = await database
      .select({
        sync: interviewSyncs,
        interview: interviews,
        candidateEmail: candidates.email,
        companyName: organization.name,
        jobTitle: jobs.title,
      })
      .from(interviewSyncs)
      .innerJoin(
        interviews,
        and(
          eq(interviews.id, interviewSyncs.interviewId),
          eq(interviews.workspaceId, workspace.id),
        ),
      )
      .innerJoin(
        candidates,
        and(
          eq(candidates.id, interviews.candidateId),
          eq(candidates.workspaceId, workspace.id),
          isNull(candidates.deletedAt),
        ),
      )
      .innerJoin(
        jobs,
        and(
          eq(jobs.id, interviews.jobId),
          eq(jobs.workspaceId, workspace.id),
          isNull(jobs.deletedAt),
        ),
      )
      .innerJoin(organization, eq(organization.id, workspace.id))
      .where(
        and(
          eq(interviewSyncs.id, input.syncId),
          eq(interviewSyncs.workspaceId, workspace.id),
        ),
      )
      .limit(1);

    if (!row) {
      // The row exists but its interview, candidate or job does not any more:
      // nothing will ever make it succeed.
      await abandonInterviewSync({
        workspaceId: workspace.id,
        syncId: input.syncId,
        reason: "The interview, candidate or job no longer exists.",
        database,
      });
      return { success: false, error: t("syncNotFound") };
    }

    const abandonReason =
      syncAbandonReason({
        operation: row.sync.operation,
        interviewStatus: row.interview.status,
        scheduledAt: row.interview.scheduledAt,
      }) ??
      ((await isProviderConnected(workspace.id, row.sync.provider))
        ? null
        : "The provider is no longer connected.");
    if (abandonReason) {
      await abandonInterviewSync({
        workspaceId: workspace.id,
        syncId: input.syncId,
        reason: abandonReason,
        database,
      });
      return { success: false, error: t("abandoned", { reason: abandonReason }) };
    }

    const workerId = input.workerId ?? `interview-sync-manual:${randomUUID()}`;
    const claimed = await claimInterviewSync({
      workspaceId: workspace.id,
      syncId: input.syncId,
      workerId,
      database,
    });
    if (!claimed) {
      return {
        success: false,
        error: t("alreadyRetrying"),
      };
    }

    const { sync, interview } = row;
    const attendees = await loadInterviewAttendeeEmails({
      workspaceId: workspace.id,
      interviewId: interview.id,
      candidateEmail: row.candidateEmail,
      database,
    });
    const timeZone = await resolveInterviewZone({
      workspaceId: workspace.id,
      kind: "interview.rescheduled",
      interviewId: interview.id,
      database,
    });
    const summary = interview.title ?? interviewTypeTitle(tl, interview.type);
    const providerLabel = PROVIDER_LABEL[sync.provider] ?? sync.provider;

    if (sync.operation === "cancel") {
      const result = await trackInterviewSync({
        workspaceId: workspace.id,
        interviewId: interview.id,
        provider: sync.provider,
        operation: "cancel",
        workerId,
        run: async () => {
          switch (sync.provider) {
            case "google_calendar":
              if (!interview.gcalEventId && !sync.providerResourceId) {
                return false;
              }
              return (await import("@/lib/gcal/sync")).cancelInterviewGCalEvent({
                workspaceId: workspace.id,
                interviewId: interview.id,
                gcalEventId:
                  interview.gcalEventId ??
                  sync.providerResourceId ??
                  gcalEventIdForInterview(interview.id),
              });
            case "zoom":
              if (!interview.zoomMeetingId && !sync.providerResourceId) return false;
              return (await import("@/lib/zoom/sync")).cancelInterviewZoomMeeting({
                workspaceId: workspace.id,
                interviewId: interview.id,
                zoomMeetingId: interview.zoomMeetingId ?? sync.providerResourceId!,
              });
            case "microsoft_teams":
              if (!interview.teamsMeetingId && !sync.providerResourceId) return false;
              return (await import("@/lib/outlook/teams-sync")).cancelInterviewTeamsMeeting({
                workspaceId: workspace.id,
                interviewId: interview.id,
                teamsMeetingId:
                  interview.teamsMeetingId ?? sync.providerResourceId!,
              });
            case "jitsi":
              if (!interview.jitsiRoom) return false;
              return (await import("@/lib/jitsi/sync")).cancelInterviewJitsiMeeting({
                workspaceId: workspace.id,
                interviewId: interview.id,
              });
          }
        },
        isSuccess: Boolean,
      });

      return result
        ? { success: true }
        : {
            success: false,
            error: t("cancelFailed", { provider: providerLabel }),
          };
    }

    type ProviderRetryResult = {
      ok: boolean;
      resourceId?: string;
      resourceUrl?: string;
    };

    const result = await trackInterviewSync<ProviderRetryResult>({
      workspaceId: workspace.id,
      interviewId: interview.id,
      provider: sync.provider,
      operation: "upsert",
      workerId,
      run: async (): Promise<ProviderRetryResult> => {
        switch (sync.provider) {
          case "google_calendar": {
            if (interview.gcalEventId) {
              const ok = await updateInterviewGCalEvent({
                workspaceId: workspace.id,
                interviewId: interview.id,
                gcalEventId: interview.gcalEventId,
                summary,
                description: interview.candidateMessage ?? "",
                start: interview.scheduledAt,
                durationMins: interview.durationMins,
                attendees: attendees.length > 0 ? attendees : undefined,
                location: interview.meetLink ?? interview.location ?? undefined,
                timeZone,
              });
              return { ok, resourceId: interview.gcalEventId };
            }
            const providerResult = await syncInterviewToGCal({
              workspaceId: workspace.id,
              interviewId: interview.id,
              summary,
              description: interview.candidateMessage ?? undefined,
              start: interview.scheduledAt,
              durationMins: interview.durationMins,
              attendees: attendees.length > 0 ? attendees : undefined,
              location: interview.meetLink ?? interview.location ?? undefined,
              // A Zoom/Teams/Jitsi/external interview already has its link:
              // the event only mirrors it. Meet is created for video
              // interviews that have no other link.
              mode:
                interview.mode === "video" && !interview.meetLink
                  ? "video"
                  : undefined,
              timeZone,
            });
            return providerResult.ok
              ? { ok: true, resourceId: providerResult.eventId, resourceUrl: providerResult.meetLink }
              : { ok: false };
          }
          case "zoom": {
            if (interview.zoomMeetingId) {
              const providerResult = await replaceInterviewToZoom({
                workspaceId: workspace.id,
                interviewId: interview.id,
                previousMeetingId: interview.zoomMeetingId,
                previousMeetLink: interview.meetLink,
                summary,
                start: interview.scheduledAt,
                durationMins: interview.durationMins,
              });
              return providerResult.ok
                ? { ok: true, resourceId: providerResult.meetingId, resourceUrl: providerResult.joinUrl }
                : { ok: false };
            }
            const providerResult = await syncInterviewToZoom({
              workspaceId: workspace.id,
              interviewId: interview.id,
              summary,
              start: interview.scheduledAt,
              durationMins: interview.durationMins,
            });
            return providerResult
              ? {
                  ok: true,
                  resourceId: providerResult.meetingId,
                  resourceUrl: providerResult.joinUrl,
                }
              : { ok: false };
          }
          case "microsoft_teams": {
            if (interview.teamsMeetingId) {
              const providerResult = await replaceInterviewToTeams({
                workspaceId: workspace.id,
                interviewId: interview.id,
                previousMeetingId: interview.teamsMeetingId,
                previousMeetLink: interview.meetLink,
                summary,
                start: interview.scheduledAt,
                durationMins: interview.durationMins,
              });
              return providerResult.ok
                ? { ok: true, resourceId: providerResult.meetingId, resourceUrl: providerResult.joinUrl }
                : { ok: false };
            }
            const providerResult = await syncInterviewToTeams({
              workspaceId: workspace.id,
              interviewId: interview.id,
              summary,
              start: interview.scheduledAt,
              durationMins: interview.durationMins,
            });
            return providerResult
              ? {
                  ok: true,
                  resourceId: providerResult.meetingId,
                  resourceUrl: providerResult.joinUrl,
                }
              : { ok: false };
          }
          case "jitsi": {
            const providerResult = await syncInterviewToJitsi({
              workspaceId: workspace.id,
              interviewId: interview.id,
            });
            return providerResult
              ? {
                  ok: true,
                  resourceId: providerResult.room,
                  resourceUrl: providerResult.joinUrl,
                }
              : { ok: false };
          }
        }
        return { ok: false };
      },
      isSuccess: (providerResult) => providerResult.ok,
      resourceId: (providerResult) => providerResult.resourceId,
      resourceUrl: (providerResult) => providerResult.resourceUrl,
    });

    if (!result.ok) {
      return {
        success: false,
        error: t("providerFailed", { provider: providerLabel }),
      };
    }
    if (interview.meetLink) {
      // The meeting is made: an email that cannot be queued must not undo that.
      await queueReplacedLinkEmail({
        workspaceId: workspace.id,
        interviewId: interview.id,
        oldLink: interview.meetLink,
        database,
      }).catch((error) => log.error(error, "replaced link email failed"));
    }
    return { success: true };
  } catch (error) {
    log.error(error, "retryInterviewSyncForWorkspace failed");
    return { success: false, error: t("retryFailed") };
  }
}

/**
 * Reconcile provider work left by a committed interview mutation. This is
 * deliberately scoped to one interview and only selects pending/failed rows;
 * a workflow retry therefore does not replay already-synced providers or send
 * a second calendar invitation.
 */
export async function retryInterviewSyncsForInterview(input: {
  workspaceId: string;
  interviewId: string;
  database?: typeof db;
}): Promise<{ attempted: number; failed: number }> {
  const database = input.database ?? db;
  const rows = await database
    .select({ id: interviewSyncs.id })
    .from(interviewSyncs)
    .where(
      and(
        eq(interviewSyncs.workspaceId, input.workspaceId),
        eq(interviewSyncs.interviewId, input.interviewId),
        // A workflow retry is an explicit operator/engine retry. It may run
        // before the ledger's exponential backoff because the node itself is
        // already the durable retry boundary.
        eq(interviewSyncs.status, "failed"),
      ),
    );

  let failed = 0;
  for (const row of rows) {
    const result = await retryInterviewSyncForWorkspace({
      workspaceId: input.workspaceId,
      syncId: row.id,
      database,
    });
    if (!result.success) failed += 1;
  }
  return { attempted: rows.length, failed };
}
