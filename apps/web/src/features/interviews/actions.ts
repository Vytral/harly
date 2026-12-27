"use server";

import { revalidatePath } from "next/cache";
import { and, desc, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { getTranslations } from "@/i18n/server";

import { db } from "@harly/db";
import {
  candidateFiles,
  candidates,
  interviews,
  jobs,
} from "@harly/db";
import { getWorkspaceContext } from "@/features/workspaces/context";
import {
  requireApplicationPermission,
  requireInterviewPermission,
} from "@/features/workspaces/permissions-server";
import { isAiLimitError } from "@/lib/ai/limit-error";
import { getWorkspaceAiConfig } from "@/lib/ai/config";
import { generateInterviewBriefWithAI } from "@/lib/ai/surfaces/generate-interview-brief";
import { summarizeInterviewNotesWithAI } from "@/lib/ai/surfaces/summarize-interview-notes";
import type { InterviewBrief, InterviewNotesSummary } from "@/lib/ai/schemas";
import { createLogger } from "@/lib/logger";
import {
  interviewTypeTitle,
  NonexistentLocalTimeError,
  parseScheduledAt,
} from "@/features/interviews/shared";
import { extractResumeText } from "@/lib/resume/extract-text";
import { resumeKeyFromUrl } from "@/lib/resume/storage-key";
import { storage } from "@/lib/storage";
import { maxResumeFileSize } from "@/lib/storage-validation";
import { pickResumeFile } from "./brief-resume";
import {
  closeInterview,
  createInterview,
  updateInterview as updateInterviewRecord,
  type CloseStatus,
} from "./lifecycle";
import { InterviewServiceError, type InterviewErrorCode } from "./errors";
import type { DeliveryResult } from "./delivery";
import { SchedulingError } from "@/features/scheduling/access";
import { closingInvitation } from "@/features/scheduling/on-behalf";
import { operationPermission } from "@/features/workspaces/operation-permissions";

const log = createLogger("interviews");

type Translate = Awaited<ReturnType<typeof getTranslations>>;

/**
 * These server actions are thin: they check the caller's permission, read the
 * form values and hand the change to the interviews service (`./lifecycle`),
 * the same code REST, workflows, MCP and Cal.com use.
 */

const ERROR_KEYS: Record<InterviewErrorCode, string> = {
  not_found: "interviewNotFound",
  application_not_found: "applicationNotFound",
  application_closed: "applicationClosed",
  candidate_inactive: "candidateOrJobInactive",
  not_a_member: "workspaceAccessDenied",
  interviewer_not_a_member: "interviewerNotInWorkspace",
  time_in_past: "timeInPast",
  interviewer_conflict: "interviewerConflict",
  not_scheduled: "noLongerScheduled",
  stale: "changedMeanwhile",
};

/** The recruiter-facing message for a refused change, or null for an unexpected error. */
function refusalMessage(t: Translate, error: unknown): string | null {
  return error instanceof InterviewServiceError ? t(ERROR_KEYS[error.code]) : null;
}

/**
 * Parse a scheduling time for an action result. A time the zone skips is a
 * validation error for the recruiter, not a silent shift.
 */
function parseInterviewTime(
  t: Translate,
  value: string,
  timeZone: string | null | undefined,
): { ok: true; when: Date } | { ok: false; error: string } {
  try {
    return { ok: true, when: parseScheduledAt(value, timeZone) };
  } catch (error) {
    if (error instanceof NonexistentLocalTimeError) {
      return {
        ok: false,
        error: t("nonexistentTime", { timeZone: timeZone ?? "" }),
      };
    }
    throw error;
  }
}

const interviewTypes = [
  "screening",
  "culture_fit",
  "technical",
  "onsite",
  "final",
] as const;
const interviewModes = ["video", "phone", "onsite"] as const;
const meetingProviders = [
  "auto",
  "google_meet",
  "zoom",
  "teams",
  "jitsi",
  "external",
] as const;
type MeetingProvider = (typeof meetingProviders)[number];

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((value) => (value.length > 0 ? value : null))
    .nullable()
    .optional();

const timeZoneField = (t: Translate) =>
  z
    .string()
    .trim()
    .max(80)
    .refine((value) => {
      if (!value) return true;
      try {
        new Intl.DateTimeFormat("en-US", { timeZone: value }).format();
        return true;
      } catch {
        return false;
      }
    }, t("invalidTimezone"))
    .nullable()
    .optional();

const idList = z.array(z.string().trim().min(1)).max(20).optional();

function buildScheduleSchema(t: Translate) {
  return z.object({
    workspaceId: z.string().min(1),
    candidateId: z.string().min(1),
    applicationId: z.string().min(1, t("pickApplication")),
    type: z.enum(interviewTypes),
    mode: z.enum(interviewModes),
    // Local datetime-string from the form (YYYY-MM-DDTHH:mm). Parsed to a Date below.
    scheduledAt: z
      .string()
      .min(1, t("pickDateTime"))
      .refine((value) => !Number.isNaN(Date.parse(value)), t("invalidDateTime")),
    timeZone: timeZoneField(t),
    durationMins: z.coerce.number().int().min(5).max(480).default(45),
    interviewerId: z
      .string()
      .trim()
      .transform((value) => (value.length > 0 ? value : null))
      .nullable()
      .optional(),
    panelIds: idList,
    title: optionalText(120),
    location: optionalText(500),
    notes: optionalText(5000),
    candidateMessage: optionalText(2000),
    meetingProvider: z.enum(meetingProviders).default("auto"),
    sendEmail: z.boolean().default(true),
    /** An open booking invitation this interview replaces. */
    invitationId: z.uuid().optional(),
  });
}

export type InterviewEmailStatus = "sent" | "failed" | "skipped";

export type ScheduleInterviewInput = {
  workspaceId: string;
  candidateId: string;
  applicationId: string;
  type: (typeof interviewTypes)[number];
  mode: (typeof interviewModes)[number];
  scheduledAt: string;
  durationMins: number;
  interviewerId?: string | null;
  /** Additional interviewers: one interview, one candidate invitation. */
  panelIds?: string[];
  title?: string | null;
  location?: string | null;
  /** Internal notes. Never sent to the candidate. */
  notes?: string | null;
  /** Shown to the candidate in the invitation. */
  candidateMessage?: string | null;
  meetingProvider?: MeetingProvider | null;
  timeZone?: string | null;
  sendEmail?: boolean;
  invitationId?: string;
};

type ActionResult = {
  success: boolean;
  error?: string;
  warning?: string;
  emailStatus?: InterviewEmailStatus;
  /** Nothing was saved because somebody else changed the interview meanwhile. */
  stale?: boolean;
  /** Accurate, non-blocking email copy; `warning` also carries it for older callers. */
  emailWarning?: string;
};

function deliveryFields(delivery: DeliveryResult, extraWarnings: string[] = []) {
  const warnings = [...new Set([...delivery.warnings, ...extraWarnings])];
  return {
    ...(delivery.emailStatus ? { emailStatus: delivery.emailStatus } : {}),
    ...(delivery.emailWarning ? { emailWarning: delivery.emailWarning } : {}),
    ...(warnings.length > 0 ? { warning: warnings.join(" ") } : {}),
  };
}

function revalidateInterviewPages(candidateId: string) {
  revalidatePath(`/dashboard/candidates/${candidateId}`);
  revalidatePath("/dashboard");
  revalidatePath("/dashboard/calendars");
}

/**
 * Create a real interview row (not a fake note). Resolves the job from the
 * application, writes the interview, and logs an activity event so it surfaces
 * in the candidate timeline and the dashboard agenda.
 */
export async function scheduleInterview(
  input: ScheduleInterviewInput,
): Promise<ActionResult & { interviewId?: string }> {
  const t = await getTranslations("server.interviews.actions");
  try {
    const parsed = buildScheduleSchema(t).safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.issues[0]?.message ?? t("invalidInterview"),
      };
    }

    const { organization: workspace, user } = await getWorkspaceContext();
    if (workspace.id !== parsed.data.workspaceId) {
      return { success: false, error: t("workspaceAccessDenied") };
    }
    await requireApplicationPermission(
      operationPermission("interview.schedule"),
      parsed.data.applicationId,
    );

    const data = parsed.data;
    const parsedWhen = parseInterviewTime(t, data.scheduledAt, data.timeZone);
    if (!parsedWhen.ok) return { success: false, error: parsedWhen.error };

    const result = await createInterview(
      { workspaceId: workspace.id, actorUserId: user.id, via: "dashboard" },
      {
        applicationId: data.applicationId,
        candidateId: data.candidateId,
        interviewerId: data.interviewerId,
        panelIds: data.panelIds,
        title: data.title,
        type: data.type,
        mode: data.mode,
        scheduledAt: parsedWhen.when,
        durationMins: data.durationMins,
        location: data.location,
        notes: data.notes,
        candidateMessage: data.candidateMessage,
      },
      {
        meetingProvider: data.meetingProvider,
        notifyCandidate: data.sendEmail,
        timeZone: data.timeZone,
        ...(data.invitationId
          ? {
              closing: await closingInvitation(
                { workspaceId: workspace.id, actorUserId: user.id },
                data.invitationId,
                data.applicationId,
              ),
            }
          : {}),
      },
    );

    revalidateInterviewPages(data.candidateId);
    return {
      success: true,
      interviewId: result.interview.id,
      ...deliveryFields(
        result.delivery,
        result.candidateOverlap ? [t("candidateOverlap")] : [],
      ),
    };
  } catch (error) {
    const refused = refusalMessage(t, error);
    if (refused) return { success: false, error: refused };
    if (error instanceof SchedulingError && error.code === "not_open") {
      return { success: false, error: t("invitationNotOpen") };
    }
    log.error(error, "scheduleInterview failed");
    return { success: false, error: t("unableToSchedule") };
  }
}

const statusSchema = z.object({
  interviewId: z.string().min(1),
  // Kept optional for backwards-compatible callers. The server never trusts
  // this value; candidateId is always read from the authorized interview row.
  candidateId: z.string().min(1).optional(),
  status: z.enum(["completed", "canceled", "no_show"]),
});

/** Close an interview from the candidate profile: it happened, was canceled, or the candidate did not show. */
export async function setInterviewStatus(input: {
  interviewId: string;
  candidateId?: string;
  status: CloseStatus;
}): Promise<ActionResult> {
  const t = await getTranslations("server.interviews.actions");
  try {
    const parsed = statusSchema.safeParse(input);
    if (!parsed.success) {
      return { success: false, error: t("invalidRequest") };
    }
    const { organization: workspace, user } = await getWorkspaceContext();
    await requireInterviewPermission("interviews:manage", parsed.data.interviewId);

    const result = await closeInterview(
      { workspaceId: workspace.id, actorUserId: user.id, via: "dashboard" },
      parsed.data.interviewId,
      parsed.data.status,
    );
    revalidateInterviewPages(result.interview.candidateId);

    const providerWarnings = result.delivery.warnings;
    return {
      success: true,
      ...(result.delivery.emailWarning ? { emailWarning: result.delivery.emailWarning } : {}),
      ...(providerWarnings.length > 0
        ? { warning: t("cancelSyncWarning", { providers: providerWarnings.join(" ") }) }
        : {}),
    };
  } catch (error) {
    const refused = refusalMessage(t, error);
    if (refused) return { success: false, error: refused };
    log.error(error, "setInterviewStatus failed");
    return { success: false, error: t("unableToUpdate") };
  }
}

function buildUpdateSchema(t: Translate) {
  return z.object({
    interviewId: z.string().min(1),
    // Legacy callers may still send this field, but it is deliberately ignored.
    candidateId: z.string().min(1).optional(),
    type: z.enum(interviewTypes).optional(),
    mode: z.enum(interviewModes).optional(),
    scheduledAt: z
      .string()
      .refine(
        (value) => value === "" || !Number.isNaN(Date.parse(value)),
        t("invalidDateTime"),
      )
      .optional(),
    timeZone: timeZoneField(t),
    durationMins: z.coerce.number().int().min(5).max(480).optional(),
    interviewerId: z
      .string()
      .trim()
      .transform((value) => (value.length > 0 ? value : null))
      .nullable()
      .optional(),
    panelIds: idList,
    title: optionalText(120),
    location: optionalText(500),
    notes: optionalText(5000),
    candidateMessage: optionalText(2000),
    meetingProvider: z.enum(meetingProviders).optional(),
    sendEmail: z.boolean().optional(),
  });
}

export type UpdateInterviewInput = {
  interviewId: string;
  candidateId?: string;
  type?: (typeof interviewTypes)[number];
  mode?: (typeof interviewModes)[number];
  scheduledAt?: string;
  timeZone?: string | null;
  durationMins?: number;
  interviewerId?: string | null;
  panelIds?: string[];
  title?: string | null;
  location?: string | null;
  /** Internal notes. Never sent to the candidate. */
  notes?: string | null;
  candidateMessage?: string | null;
  meetingProvider?: MeetingProvider;
  /** Default true: the candidate hears about a change to time, place or format. */
  sendEmail?: boolean;
};

/**
 * Edit any combination of interview fields. Only a real change to the time,
 * duration, format, place or people reaches the video and calendar providers
 * and the candidate; saving the form untouched does nothing.
 */
export async function updateInterview(
  input: UpdateInterviewInput,
): Promise<ActionResult> {
  const t = await getTranslations("server.interviews.actions");
  try {
    const parsed = buildUpdateSchema(t).safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.issues[0]?.message ?? t("invalidInput"),
      };
    }
    const { organization: workspace, user } = await getWorkspaceContext();
    const data = parsed.data;
    await requireInterviewPermission("interviews:manage", data.interviewId);

    let when: Date | undefined;
    if (data.scheduledAt && data.scheduledAt !== "") {
      const parsedWhen = parseInterviewTime(t, data.scheduledAt, data.timeZone);
      if (!parsedWhen.ok) return { success: false, error: parsedWhen.error };
      when = parsedWhen.when;
    }

    const result = await updateInterviewRecord(
      { workspaceId: workspace.id, actorUserId: user.id, via: "dashboard" },
      data.interviewId,
      {
        type: data.type,
        mode: data.mode,
        title: data.title,
        scheduledAt: when,
        durationMins: data.durationMins,
        location: data.location,
        notes: data.notes,
        candidateMessage: data.candidateMessage,
        interviewerId: data.interviewerId,
        panelIds: data.panelIds,
      },
      {
        meetingProvider: data.meetingProvider,
        notifyCandidate: data.sendEmail,
        timeZone: data.timeZone,
      },
    );
    revalidateInterviewPages(result.interview.candidateId);
    return { success: true, ...deliveryFields(result.delivery) };
  } catch (error) {
    const refused = refusalMessage(t, error);
    if (refused) {
      const stale = error instanceof InterviewServiceError && error.code === "stale";
      return { success: false, error: refused, ...(stale ? { stale } : {}) };
    }
    log.error(error, "updateInterview failed");
    return { success: false, error: t("unableToUpdate") };
  }
}

/** Move an interview to a new date and time. Duration and place stay as they are unless given. */
export async function rescheduleInterview(input: {
  interviewId: string;
  candidateId?: string;
  scheduledAt: string;
  timeZone?: string | null;
  durationMins?: number;
  location?: string | null;
}): Promise<ActionResult> {
  const t = await getTranslations("server.interviews.actions");
  if (!input.scheduledAt) return { success: false, error: t("pickDateTime") };
  return updateInterview({
    interviewId: input.interviewId,
    scheduledAt: input.scheduledAt,
    timeZone: input.timeZone,
    durationMins: input.durationMins,
    location: input.location,
  });
}

// ── Interview Brief ─────────────────────────────────────────────────────────

const briefSchema = z.object({ interviewId: z.uuid() });

export type GenerateInterviewBriefResult =
  | { success: true; brief: InterviewBrief }
  | { success: false; error: string; reason?: "not_configured" };

/** Generate (or regenerate) an AI pre-interview brief and persist it on the row. */
export async function generateInterviewBriefAction(input: {
  interviewId: string;
}): Promise<GenerateInterviewBriefResult> {
  const t = await getTranslations("server.interviews.actions");
  const tl = await getTranslations("labels.interviews");
  const parsed = briefSchema.safeParse(input);
  if (!parsed.success) {
    return { success: false, error: t("invalidInterview") };
  }

  let context;
  try {
    context = await requireInterviewPermission(
      "collab:write",
      parsed.data.interviewId,
    );
  } catch {
    return {
      success: false,
      error: t("briefPermission"),
    };
  }
  const workspaceId = context.organization.id;

  const aiConfig = await getWorkspaceAiConfig(workspaceId);
  if (!aiConfig) {
    return {
      success: false,
      error: t("aiNotConfigured"),
      reason: "not_configured",
    };
  }

  const [briefRow] = await db
    .select({
      id: interviews.id,
      type: interviews.type,
      title: interviews.title,
      notes: interviews.notes,
      scheduledAt: interviews.scheduledAt,
      durationMins: interviews.durationMins,
      candidateId: interviews.candidateId,
      candidateFirst: candidates.firstName,
      candidateLast: candidates.lastName,
      candidateHeadline: candidates.headline,
      candidateLocation: candidates.location,
      candidateSkills: candidates.skills,
      candidateExperienceYears: candidates.experienceYears,
      jobTitle: jobs.title,
      jobDescription: jobs.description,
      jobRequirements: jobs.requirements,
    })
    .from(interviews)
    .innerJoin(
      candidates,
      and(
        eq(candidates.id, interviews.candidateId),
        eq(candidates.workspaceId, workspaceId),
        isNull(candidates.deletedAt),
      ),
    )
    .innerJoin(
      jobs,
      and(
        eq(jobs.id, interviews.jobId),
        eq(jobs.workspaceId, workspaceId),
        isNull(jobs.deletedAt),
      ),
    )
    .where(
      and(
        eq(interviews.id, parsed.data.interviewId),
        eq(interviews.workspaceId, workspaceId),
      ),
    )
    .limit(1);

  if (!briefRow) {
    return { success: false, error: t("interviewNotFound") };
  }

  // Load resume text for richer brief context.
  let resumeText: string | null = null;
  const files = await db
    .select({
      fileName: candidateFiles.fileName,
      fileUrl: candidateFiles.fileUrl,
      parsedAt: candidateFiles.parsedAt,
    })
    .from(candidateFiles)
    .where(
      and(
        eq(candidateFiles.workspaceId, workspaceId),
        eq(candidateFiles.candidateId, briefRow.candidateId),
      ),
    )
    .orderBy(desc(candidateFiles.createdAt))
    .limit(20);
  // Only a resume feeds the brief, not whichever file is newest.
  const resumeFile = pickResumeFile(files);

  if (resumeFile) {
    const key = resumeKeyFromUrl(resumeFile.fileUrl);
    if (key) {
      try {
        const buffer = await storage.read(key);
        if (buffer.byteLength > 0 && buffer.byteLength <= maxResumeFileSize) {
          const { text } = await extractResumeText({
            buffer,
            fileName: resumeFile.fileName,
          });
          resumeText = text.trim() || null;
        }
      } catch {
        // Resume unavailable , proceed without it.
      }
    }
  }

  function stripHtml(html: string | null): string {
    if (!html) return "";
    return html
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  try {
    // The AI surface owns the prompt, so candidate identity follows the
    // workspace anonymization setting exactly as it does everywhere else.
    const brief = await generateInterviewBriefWithAI(aiConfig, {
      candidate: {
        fullName: `${briefRow.candidateFirst} ${briefRow.candidateLast}`.trim(),
        headline: briefRow.candidateHeadline,
        location: briefRow.candidateLocation,
        skills: Array.isArray(briefRow.candidateSkills)
          ? (briefRow.candidateSkills as string[])
          : [],
        experienceYears: briefRow.candidateExperienceYears,
        resumeText,
      },
      job: {
        title: briefRow.jobTitle,
        description: stripHtml(briefRow.jobDescription),
        requirements: briefRow.jobRequirements
          ? stripHtml(briefRow.jobRequirements)
          : null,
        keywords: [],
      },
      interview: {
        type: interviewTypeTitle(tl, briefRow.type),
        scheduledAt: briefRow.scheduledAt,
        interviewerName: null,
        durationMins: briefRow.durationMins,
        notes: briefRow.notes,
      },
      existingScore: null,
    });

    await db
      .update(interviews)
      .set({ briefContent: brief, updatedAt: new Date() })
      .where(
        and(
          eq(interviews.id, parsed.data.interviewId),
          eq(interviews.workspaceId, workspaceId),
        ),
      );

    revalidatePath(`/dashboard/candidates/${briefRow.candidateId}`);
    return { success: true, brief };
  } catch (briefError) {
    if (isAiLimitError(briefError)) return { success: false, error: (await getTranslations("server.aiUsage"))("limitReached") };
    log.error(briefError, "generateInterviewBriefAction failed");
    return {
      success: false,
      error:
        t("briefFailed"),
    };
  }
}

// ── Interview Notes Summarizer ───────────────────────────────────────────────

function buildSummarizeSchema(t: Translate) {
  return z.object({
  interviewId: z.uuid(),
  rawNotes: z.string().trim().min(1, t("notesRequired")).max(8000),
  });
}

export type SummarizeInterviewNotesResult =
  | { success: true; summary: InterviewNotesSummary }
  | { success: false; error: string; reason?: "not_configured" };

/** Summarize raw post-interview notes into structured AI output (not persisted). */
export async function summarizeInterviewNotesAction(input: {
  interviewId: string;
  rawNotes: string;
}): Promise<SummarizeInterviewNotesResult> {
  const t = await getTranslations("server.interviews.actions");
  const tl = await getTranslations("labels.interviews");
  const parsed = buildSummarizeSchema(t).safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? t("invalidInput"),
    };
  }

  let context;
  try {
    context = await requireInterviewPermission(
      "collab:write",
      parsed.data.interviewId,
    );
  } catch {
    return {
      success: false,
      error: t("summaryPermission"),
    };
  }
  const workspaceId = context.organization.id;

  const aiConfig = await getWorkspaceAiConfig(workspaceId);
  if (!aiConfig) {
    return {
      success: false,
      error: t("aiNotConfigured"),
      reason: "not_configured",
    };
  }

  const [sumRow] = await db
    .select({
      type: interviews.type,
      title: interviews.title,
      candidateFirst: candidates.firstName,
      candidateLast: candidates.lastName,
      jobTitle: jobs.title,
    })
    .from(interviews)
    .innerJoin(
      candidates,
      and(
        eq(candidates.id, interviews.candidateId),
        eq(candidates.workspaceId, workspaceId),
        isNull(candidates.deletedAt),
      ),
    )
    .innerJoin(
      jobs,
      and(
        eq(jobs.id, interviews.jobId),
        eq(jobs.workspaceId, workspaceId),
        isNull(jobs.deletedAt),
      ),
    )
    .where(
      and(
        eq(interviews.id, parsed.data.interviewId),
        eq(interviews.workspaceId, workspaceId),
      ),
    )
    .limit(1);

  if (!sumRow) {
    return { success: false, error: t("interviewNotFound") };
  }

  try {
    const summary = await summarizeInterviewNotesWithAI(aiConfig, {
      rawNotes: parsed.data.rawNotes,
      candidateName: `${sumRow.candidateFirst} ${sumRow.candidateLast}`,
      jobTitle: sumRow.jobTitle,
      interviewType:
        sumRow.title ?? interviewTypeTitle(tl, sumRow.type),
    });

    return { success: true, summary };
  } catch (sumError) {
    if (isAiLimitError(sumError)) return { success: false, error: (await getTranslations("server.aiUsage"))("limitReached") };
    log.error(sumError, "summarizeInterviewNotesAction failed");
    return {
      success: false,
      error:
        t("summaryFailed"),
    };
  }
}
