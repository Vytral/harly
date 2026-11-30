import { NextResponse, type NextRequest } from "next/server";

import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";

import {
  applications,
  candidates,
  db,
  interviews,
  jobs,
  member,
  user,
  workspaceSettings,
} from "@harly/db";
import {
  closeInterview,
  createInterview,
  updateInterview,
  type InterviewContext,
} from "@/features/interviews/lifecycle";
import { InterviewServiceError } from "@/features/interviews/errors";
import { inferMode, inferType } from "@/features/interviews/cal-booking";
import { verifyCalSignature } from "@/lib/cal/client";
import { createLogger } from "@/lib/logger";

const log = createLogger("api-cal-webhook");

export const runtime = "nodejs";

type CalPerson = { email?: string; name?: string; timeZone?: string };
type CalWebhookBody = {
  triggerEvent?: string;
  payload?: {
    uid?: string;
    /** On a reschedule: the booking this one replaces. */
    rescheduleUid?: string;
    bookingId?: number;
    startTime?: string;
    endTime?: string;
    title?: string;
    type?: string;
    attendees?: CalPerson[];
    organizer?: CalPerson;
    hosts?: CalPerson[];
    metadata?: Record<string, unknown>;
    location?: string;
    videoCallData?: { url?: string };
  };
};

type CalAction = "scheduled" | "rescheduled" | "canceled";

function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function actionForEvent(event: string): CalAction | null {
  if (event === "BOOKING_CREATED") return "scheduled";
  if (event === "BOOKING_RESCHEDULED") return "rescheduled";
  if (event === "BOOKING_CANCELLED") return "canceled";
  return null;
}

/** Workspace members whose email matches the booking's hosts, the organizer first. */
async function resolveHosts(
  workspaceId: string,
  people: Array<CalPerson | undefined>,
): Promise<string[]> {
  const emails = [
    ...new Set(
      people
        .map((person) => person?.email?.trim().toLowerCase())
        .filter((email): email is string => Boolean(email)),
    ),
  ];
  if (emails.length === 0) return [];
  const rows = await db
    .select({ id: user.id, email: user.email })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(
      and(
        eq(member.organizationId, workspaceId),
        eq(member.status, "active"),
        inArray(sql`lower(${user.email})`, emails),
      ),
    );
  const byEmail = new Map(rows.map((row) => [row.email.toLowerCase(), row.id]));
  return emails
    .map((email) => byEmail.get(email))
    .filter((id): id is string => Boolean(id));
}

async function resolveApplication(input: {
  workspaceId: string;
  metadata: Record<string, unknown>;
  attendees?: CalPerson[];
}) {
  const select = {
    id: applications.id,
    jobId: applications.jobId,
    candidateId: applications.candidateId,
  };
  const metadataApplicationId = asString(input.metadata.applicationId);
  if (metadataApplicationId) {
    const [application] = await db
      .select(select)
      .from(applications)
      .innerJoin(
        candidates,
        and(
          eq(candidates.id, applications.candidateId),
          eq(candidates.workspaceId, input.workspaceId),
          isNull(candidates.deletedAt),
        ),
      )
      .innerJoin(
        jobs,
        and(
          eq(jobs.id, applications.jobId),
          eq(jobs.workspaceId, input.workspaceId),
          isNull(jobs.deletedAt),
        ),
      )
      .where(
        and(
          eq(applications.id, metadataApplicationId),
          eq(applications.workspaceId, input.workspaceId),
        ),
      )
      .limit(1);
    if (application) return application;
  }

  const attendeeEmail = input.attendees?.find((attendee) => attendee.email)?.email;
  if (!attendeeEmail) return null;
  // The most recent application that can still take an interview.
  const [application] = await db
    .select(select)
    .from(applications)
    .innerJoin(
      candidates,
      and(
        eq(candidates.id, applications.candidateId),
        eq(candidates.workspaceId, input.workspaceId),
        sql`lower(${candidates.email}) = ${attendeeEmail.toLowerCase()}`,
        isNull(candidates.deletedAt),
      ),
    )
    .innerJoin(
      jobs,
      and(
        eq(jobs.id, applications.jobId),
        eq(jobs.workspaceId, input.workspaceId),
        isNull(jobs.deletedAt),
      ),
    )
    .where(
      and(
        eq(applications.workspaceId, input.workspaceId),
        eq(applications.status, "active"),
      ),
    )
    .orderBy(desc(applications.appliedAt))
    .limit(1);
  return application ?? null;
}

function bookingDuration(start: Date, endTime: string | undefined): number {
  const end = endTime ? new Date(endTime) : null;
  return end && !Number.isNaN(end.getTime()) && end.getTime() > start.getTime()
    ? Math.max(5, Math.round((end.getTime() - start.getTime()) / 60_000))
    : 45;
}

export async function POST(request: NextRequest) {
  const workspaceId = request.nextUrl.searchParams.get("ws");
  if (!workspaceId) {
    return NextResponse.json({ error: "Missing workspace." }, { status: 400 });
  }

  const rawBody = await request.text();
  const [settings] = await db
    .select({ secret: workspaceSettings.calWebhookSecret })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, workspaceId))
    .limit(1);

  if (!settings?.secret) {
    return NextResponse.json({ error: "Cal.com not configured." }, { status: 404 });
  }

  const signature = request.headers.get("x-cal-signature-256");
  if (!verifyCalSignature(rawBody, signature, settings.secret)) {
    return NextResponse.json({ error: "Invalid signature." }, { status: 401 });
  }

  let body: CalWebhookBody;
  try {
    body = JSON.parse(rawBody) as CalWebhookBody;
  } catch (error) {
    log.error(error, "cal webhook JSON parse failed");
    return NextResponse.json({ error: "Invalid JSON." }, { status: 400 });
  }

  const action = actionForEvent(body.triggerEvent ?? "");
  const payload = body.payload ?? {};
  const uid = asString(payload.uid);
  if (!uid) return NextResponse.json({ ok: true, skipped: "no booking uid" });
  if (!action) {
    return NextResponse.json({ ok: true, skipped: body.triggerEvent ?? "unknown" });
  }

  // The same service as the dashboard, REST and the AI: the webhook is one
  // more way to create, move and cancel an interview. Cal.com already told the
  // candidate, so Harly emails only the interviewers.
  const ctx: InterviewContext = { workspaceId, actorUserId: null, via: "cal.com" };
  const previousUid = asString(payload.rescheduleUid);
  const [current] = await db
    .select()
    .from(interviews)
    .where(
      and(
        eq(interviews.workspaceId, workspaceId),
        or(
          eq(interviews.calBookingUid, uid),
          previousUid ? eq(interviews.calBookingUid, previousUid) : undefined,
        ),
      ),
    )
    .limit(1);

  try {
    if (action === "canceled") {
      if (!current || current.status !== "scheduled") {
        return NextResponse.json({ ok: true, skipped: "already terminal or inactive" });
      }
      await closeInterview(ctx, current.id, "canceled", { notifyCandidate: false, externalBooking: true });
      return NextResponse.json({ ok: true });
    }

    const when = payload.startTime ? new Date(payload.startTime) : null;
    if (!when || Number.isNaN(when.getTime())) {
      return NextResponse.json({ ok: true, skipped: "no start time" });
    }
    const durationMins = bookingDuration(when, payload.endTime);
    const location = asString(payload.videoCallData?.url) ?? asString(payload.location);

    if (current) {
      if (action === "scheduled" || current.status !== "scheduled") {
        return NextResponse.json({ ok: true, skipped: "duplicate or terminal booking" });
      }
      // A booking moved from Harly echoes back here: nothing differs, so
      // nothing happens except remembering the booking's new uid.
      await updateInterview(
        ctx,
        current.id,
        { scheduledAt: when, durationMins, ...(location ? { location } : {}) },
        { notifyCandidate: false, externalBooking: true, calBookingUid: uid },
      );
      if (current.calBookingUid !== uid) {
        await db
          .update(interviews)
          .set({ calBookingUid: uid })
          .where(and(eq(interviews.id, current.id), eq(interviews.workspaceId, workspaceId)));
      }
      return NextResponse.json({ ok: true });
    }

    if (action === "rescheduled") {
      // An out-of-order reschedule must not manufacture a new interview.
      return NextResponse.json({ ok: true, skipped: "unknown booking reschedule" });
    }

    const application = await resolveApplication({
      workspaceId,
      metadata: payload.metadata ?? {},
      attendees: payload.attendees,
    });
    if (!application) {
      return NextResponse.json({ ok: true, skipped: "could not resolve candidate" });
    }
    const hostIds = await resolveHosts(workspaceId, [payload.organizer, ...(payload.hosts ?? [])]);
    const [lead, ...panel] = hostIds;

    await createInterview(
      ctx,
      {
        applicationId: application.id,
        candidateId: application.candidateId,
        interviewerId: lead ?? null,
        panelIds: panel,
        title: asString(payload.title),
        type: inferType({ metadata: payload.metadata, title: payload.title ?? payload.type }),
        mode: inferMode(asString(payload.location)),
        scheduledAt: when,
        durationMins,
        location,
      },
      {
        source: "cal.com",
        calBookingUid: uid,
        allowPast: true,
        notifyCandidate: false,
        externalBooking: true,
      },
    );
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof InterviewServiceError) {
      // A booking Harly cannot hold (closed application, interviewer clash) is
      // reported to Cal.com as handled; retrying would not change the answer.
      log.warn({ code: error.code, uid }, "cal booking skipped");
      return NextResponse.json({ ok: true, skipped: error.code });
    }
    throw error;
  }
}
