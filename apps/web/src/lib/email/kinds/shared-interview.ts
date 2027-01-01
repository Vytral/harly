import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { resolveEmailLocale } from "@harly/config/email-locale";
import { buildIcsAttachment, interviewIcsUid } from "@harly/emails";
import { applications, db, interviews } from "@harly/db";

import {
  interviewModeTitle,
  interviewTypeTitle,
} from "@/features/interviews/shared";
import { rejectionsHeldFromCandidate } from "@/features/portal/rejection-visibility";
import { translatorFor } from "@/i18n/translator";
import { getWorkspaceEmailBranding } from "@/lib/email/branding";
import {
  formatInterviewWhen,
  resolveInterviewTimeZone,
} from "@/lib/email/interview-time";

import { manageLink } from "@/features/scheduling/manage-link";

import { byCandidateEmail } from "./locale";
import { optional, required } from "./payload";
import {
  hasActiveCandidateRecipient,
  log,
  recordOutboundConversation,
} from "./shared";
import { defineOutboxKind, type Delivered, type OutboxContext } from "./define";

export type InterviewEmailPayload = {
  candidateEmail?: string;
  candidateName?: string;
  companyName?: string;
  jobTitle?: string;
  interviewType?: string;
  /** Stable ids; rendered in the recipient's language. `interviewType` and `mode` are the sender's-language fallback for older rows. */
  interviewTypeId?: string;
  modeId?: string;
  scheduledAt?: string;
  /** IANA zone the interview was scheduled in. Missing on older payloads. */
  timeZone?: string | null;
  mode?: string;
  location?: string;
  durationMins?: number;
  /**
   * What the team chose to tell the candidate. The internal interview notes
   * never reach this payload; older queued rows carried them under `notes`,
   * which is deliberately ignored.
   */
  candidateMessage?: string;
  replyTo?: string | null;
  interviewerName?: string;
  recipientLocale?: string | null;
  /** Stable calendar identity and revision; older rows lack them. */
  interviewId?: string;
  revision?: number;
};

export const APPLICATION_CLOSED_NOTE = "The application is no longer active.";

const INCOMPLETE = "Missing interview email recipient or context.";
/** Nobody is reminded of an interview for an application that was closed. */
export function applicationClosed(
  current: { applicationStatus?: string } | null,
): boolean {
  return Boolean(
    current?.applicationStatus && current.applicationStatus !== "active",
  );
}

/**
 * Re-read the interview at delivery. A queued email can wait behind a retry or
 * an outage while the interview is canceled or moved; sending the stale invite
 * then would contradict what the candidate was already told.
 * Returns the reason to drop the email, or null to send it.
 */
export function staleInterviewEmailReason(
  kind: string,
  payload: Pick<InterviewEmailPayload, "scheduledAt" | "revision">,
  current: {
    status: string;
    scheduledAt: Date;
    updatedAt: Date;
    applicationStatus?: string;
    meetLink?: string | null;
  } | null,
  location?: string,
): string | null {
  if (!current) return null;
  if (kind === "interview.canceled") return null;
  if (current.status !== "scheduled")
    return "The interview is no longer scheduled.";
  if (kind === "interview.link.ready") {
    if (applicationClosed(current)) return APPLICATION_CLOSED_NOTE;
    return current.meetLink !== location || current.scheduledAt.toISOString() !== payload.scheduledAt
      ? "The interview or its link changed after this email was queued."
      : null;
  }
  if (kind === "interview.reminder") {
    return applicationClosed(current) ? APPLICATION_CLOSED_NOTE : null;
  }
  // A newer change superseded this email: it will send (or has sent) its own.
  if (
    typeof payload.revision === "number" &&
    current.updatedAt.getTime() > payload.revision &&
    payload.scheduledAt &&
    new Date(payload.scheduledAt).getTime() !== current.scheduledAt.getTime()
  ) {
    return "The interview was moved after this email was queued.";
  }
  return null;
}

export async function currentInterviewState(
  workspaceId: string,
  interviewId: string | undefined,
  database: typeof db,
) {
  if (!interviewId) return null;
  const [state] = await database
    .select({
      applicationId: interviews.applicationId,
      status: interviews.status,
      scheduledAt: interviews.scheduledAt,
      meetLink: interviews.meetLink,
      updatedAt: interviews.updatedAt,
      applicationStatus: applications.status,
    })
    .from(interviews)
    .innerJoin(applications, eq(applications.id, interviews.applicationId))
    .where(
      and(
        eq(interviews.id, interviewId),
        eq(interviews.workspaceId, workspaceId),
      ),
    )
    .limit(1);
  if (!state) return null;
  // Reminders and cancellations read as usual while a rejection is held.
  const held =
    state.applicationStatus === "rejected" &&
    (await rejectionsHeldFromCandidate(workspaceId, [state.applicationId])).has(state.applicationId);
  return held ? { ...state, applicationStatus: "active" as const } : state;
}

const payloadSchema = z.looseObject({
  candidateEmail: required(INCOMPLETE),
  candidateName: optional(),
  companyName: required(INCOMPLETE),
  jobTitle: required(INCOMPLETE),
  interviewType: optional(),
  interviewTypeId: optional(),
  modeId: optional(),
  scheduledAt: optional(),
  timeZone: optional<string | null>(),
  mode: optional(),
  location: optional(),
  durationMins: optional<number>(),
  candidateMessage: optional(),
  replyTo: optional<string | null>(),
  interviewerName: optional(),
  recipientLocale: optional<string | null>(),
  interviewId: optional(),
  revision: optional<number>(),
});

type Payload = z.infer<typeof payloadSchema>;
type Current = Awaited<ReturnType<typeof currentInterviewState>>;

/** Labels, dates and calendar files in the candidate's language and the interview's time zone. */
async function prepare({ row }: OutboxContext, payload: Payload, when: Date) {
  const timeZone = resolveInterviewTimeZone(payload.timeZone);
  const recipientLocale = resolveEmailLocale(payload.recipientLocale);
  const whenLabel = formatInterviewWhen(when, timeZone, recipientLocale);
  // Date and time as separate template variables: a custom template can say
  // "on {{interview_date}} at {{interview_time}}" without repeating the other.
  const dateLabel = new Intl.DateTimeFormat(recipientLocale, {
    timeZone,
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(when);
  const timeLabel = new Intl.DateTimeFormat(recipientLocale, {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(when);
  const branding = await getWorkspaceEmailBranding(row.workspaceId);
  const recipientLabels = translatorFor(recipientLocale, "labels.interviews");
  const interviewTypeLabel = payload.interviewTypeId
    ? interviewTypeTitle(recipientLabels, payload.interviewTypeId)
    : (payload.interviewType ?? interviewTypeTitle(recipientLabels, ""));
  const interviewModeLabel = payload.modeId
    ? interviewModeTitle(recipientLabels, payload.modeId)
    : payload.mode;
  const [firstName, ...lastName] = (payload.candidateName ?? "")
    .trim()
    .split(/\s+/);
  const common = {
    candidateName: firstName ?? "",
    locale: recipientLocale,
    companyName: payload.companyName,
    companyLogoUrl: branding.logoUrl ?? undefined,
    hideBranding: branding.hideBranding,
    accentColor: branding.primaryColor ?? undefined,
    socialLinks: branding.socialLinks,
    jobTitle: payload.jobTitle,
  };
  const duration = payload.durationMins
    ? `${payload.durationMins} min`
    : undefined;
  // One calendar entry per interview: the invite, every reschedule and the
  // cancellation share the UID and carry a non-decreasing SEQUENCE.
  const calendarUid = payload.interviewId ?? row.id;
  const calendarSequence =
    typeof payload.revision === "number"
      ? Math.floor(payload.revision / 1000)
      : 0;
  const calendarAttachments = (method: "REQUEST" | "CANCEL") => [
    buildIcsAttachment({
      uid: interviewIcsUid(calendarUid),
      method,
      sequence: calendarSequence,
      summary: `${interviewTypeLabel} — ${payload.jobTitle}`,
      start: when,
      durationMins: payload.durationMins ?? 60,
      description: method === "REQUEST" ? payload.candidateMessage : undefined,
      location: payload.location,
      organizer: payload.replyTo
        ? { email: payload.replyTo, name: payload.companyName }
        : undefined,
      attendee: payload.candidateEmail
        ? { email: payload.candidateEmail, name: payload.candidateName }
        : undefined,
    }),
  ];
  const manageUrl = payload.interviewId
    ? await manageLink({
        workspaceId: row.workspaceId,
        interviewId: payload.interviewId,
        rebookOnly: row.kind === "interview.canceled",
      })
    : null;
  return {
    manageUrl: manageUrl ?? undefined,
    branding,
    common,
    whenLabel,
    dateLabel,
    timeLabel,
    duration,
    firstName,
    lastName,
    recipientLocale,
    recipientLabels,
    interviewTypeLabel,
    interviewModeLabel,
    calendarAttachments,
  };
}

type Composition = OutboxContext &
  Awaited<ReturnType<typeof prepare>> & {
    payload: Payload;
    when: Date;
    current: Current;
  };

/** The candidate interview emails differ only in what they say. */
export function defineInterviewKind(definition: {
  kind: string;
  /** Renders and sends the email. A throw is recorded as a refused send. */
  compose: (
    context: Composition,
  ) => Promise<{ subject: string; delivered: Delivered | false }>;
  /** A second line under the subject in the conversation record. */
  summaryDetails?: (context: Composition) => string;
}) {
  return defineOutboxKind({
    kind: definition.kind,
    suppression: "transactional",
    localeRecipient: byCandidateEmail,
    payload: payloadSchema,
    async check({ row, database, fail, cancel }, payload) {
      if (
        !(await hasActiveCandidateRecipient(
          row.workspaceId,
          payload.candidateEmail,
        ))
      ) {
        return { done: await fail("The candidate is no longer active.") };
      }
      const when = payload.scheduledAt ? new Date(payload.scheduledAt) : null;
      if (!when || Number.isNaN(when.getTime())) {
        return { done: await fail("Missing or invalid interview schedule.") };
      }
      const current = await currentInterviewState(
        row.workspaceId,
        payload.interviewId,
        database,
      );
      const stale = staleInterviewEmailReason(row.kind, payload, current, payload.location);
      if (stale) return { done: await cancel(stale) };
      return { data: { when, current } };
    },
    async deliver(context, payload, { when, current }) {
      const { row, fail, markSent } = context;
      const composition = {
        ...context,
        ...(await prepare(context, payload, when)),
        payload,
        when,
        current,
      };
      let result: Awaited<ReturnType<typeof definition.compose>> | null = null;
      try {
        result = await definition.compose(composition);
      } catch (error) {
        log.error(error, "interview email render/send failed");
      }
      if (!result?.delivered)
        return fail("Email provider did not accept the interview email.");
      const { subject: interviewSubject, delivered } = result;
      await markSent(delivered);
      await recordOutboundConversation({
        workspaceId: row.workspaceId,
        toEmail: payload.candidateEmail,
        subject: interviewSubject,
        outboxRowId: row.id,
        // The rendered text holds the link that changes the interview, which
        // only the candidate may have.
        delivered: composition.manageUrl
          ? { ...delivered, text: undefined as unknown as string }
          : delivered,
        textBody: [
          `${interviewSubject} — ${composition.whenLabel}`,
          definition.summaryDetails?.(composition) ?? null,
        ]
          .filter(Boolean)
          .join("\n"),
      });
      return true;
    },
  });
}

export async function interviewCandidateId(
  workspaceId: string,
  interviewId: string,
  database: typeof db,
): Promise<string | null> {
  const [row] = await database
    .select({ candidateId: interviews.candidateId })
    .from(interviews)
    .where(and(eq(interviews.workspaceId, workspaceId), eq(interviews.id, interviewId)))
    .limit(1);
  return row?.candidateId ?? null;
}
