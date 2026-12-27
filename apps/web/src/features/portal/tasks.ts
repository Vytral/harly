/**
 * What counts as "waiting on the candidate" in the portal. The dashboard and
 * the cards on the application page both decide it here, so they cannot
 * disagree. Free of server-only imports: client components use it too.
 */
import { canCandidateUpload, type DocumentRequestStatus } from "@/features/documents/requests-shared";
import { interviewTypeTitle } from "@/features/interviews/shared";
import type { PortalBooking } from "@/features/scheduling/portal";
import type { PortalInterviewItemData } from "./PortalInterviewItem";

export type DocumentRequestAction = "upload" | "sign";

/**
 * What the candidate has to do for a document request, if anything. An accepted
 * document can still need their signature, when a signature was asked for later.
 */
export function documentRequestAction(request: {
  status: DocumentRequestStatus;
  awaitingCandidateSignature: boolean;
}): DocumentRequestAction | null {
  if (canCandidateUpload(request.status)) return "upload";
  return request.awaitingCandidateSignature ? "sign" : null;
}

/** The offer is waiting for the candidate's answer. */
export function offerAwaitsCandidate(
  offer: { status: string; expiresAt: Date | null },
  now: Date,
): boolean {
  return offer.status === "sent" && !(offer.expiresAt && offer.expiresAt <= now);
}

/** The interview is still ahead. */
export function interviewIsUpcoming(
  interview: { status: string; scheduledAt: Date },
  now: Date,
): boolean {
  return interview.status === "scheduled" && interview.scheduledAt > now;
}

/** What the candidate may still do by themselves with this interview. */
export function selfServiceFor(
  interviewId: string,
  bookings: readonly PortalBooking[],
): PortalInterviewItemData["selfService"] {
  for (const booking of bookings) {
    if (booking.state === "booked" && booking.interviewId === interviewId) {
      return { invitationId: booking.invitationId, reschedule: booking.reschedule, cancel: booking.cancel };
    }
  }
  return undefined;
}

type TaskContext = { applicationId: string; jobTitle: string; deadline: Date | null };

export type PortalTask = TaskContext &
  (
    | { kind: "offer"; offerTitle: string | null; requiresSignature: boolean }
    | { kind: "documents"; action: DocumentRequestAction; count: number }
    | { kind: "booking"; invitationId: string; interviewTitle: string }
    | { kind: "interview"; interview: PortalInterviewItemData }
  );

const KIND_ORDER: Record<PortalTask["kind"], number> = { offer: 0, documents: 1, booking: 2, interview: 3 };

/**
 * Everything the candidate has to do across their open applications, the
 * nearest deadline first. Tasks without a deadline come last. Pass applications
 * as the candidate sees them (`asCandidateSees`).
 */
export function candidateTasks(input: {
  applications: ReadonlyArray<{ id: string; jobTitle: string }>;
  offers: ReadonlyArray<{
    applicationId: string;
    status: string;
    title: string | null;
    expiresAt: Date | null;
    signing: string;
  }>;
  requests: ReadonlyArray<{
    applicationId: string;
    status: DocumentRequestStatus;
    dueAt: string | null;
    awaitingCandidateSignature: boolean;
    signatureExpiresAt: string | null;
  }>;
  interviews: ReadonlyArray<PortalInterviewItemData & { applicationId: string }>;
  /** Invitations (`listPortalBookings`); the open ones are a choice to make. */
  bookings?: readonly PortalBooking[];
  /** Names an invitation that has no name of its own. */
  tInterviews?: Parameters<typeof interviewTypeTitle>[0];
  now: Date;
}): PortalTask[] {
  const { now } = input;
  const jobTitles = new Map(input.applications.map((application) => [application.id, application.jobTitle]));
  const tasks: PortalTask[] = [];

  for (const offer of input.offers) {
    const jobTitle = jobTitles.get(offer.applicationId);
    if (jobTitle === undefined || !offerAwaitsCandidate(offer, now)) continue;
    tasks.push({
      kind: "offer",
      applicationId: offer.applicationId,
      jobTitle,
      deadline: offer.expiresAt,
      offerTitle: offer.title,
      requiresSignature: offer.signing !== "none",
    });
  }

  // One task per application and action, due when the first of its documents is.
  const documents = new Map<string, Extract<PortalTask, { kind: "documents" }>>();
  for (const request of input.requests) {
    const jobTitle = jobTitles.get(request.applicationId);
    const action = documentRequestAction(request);
    if (jobTitle === undefined || !action) continue;
    const due = action === "sign" ? request.signatureExpiresAt : request.dueAt;
    const deadline = due ? new Date(due) : null;
    const key = `${request.applicationId}:${action}`;
    const task = documents.get(key);
    if (!task) {
      documents.set(key, {
        kind: "documents",
        applicationId: request.applicationId,
        jobTitle,
        deadline,
        action,
        count: 1,
      });
      continue;
    }
    task.count += 1;
    if (deadline && (!task.deadline || deadline < task.deadline)) task.deadline = deadline;
  }
  tasks.push(...documents.values());

  for (const booking of input.bookings ?? []) {
    const jobTitle = jobTitles.get(booking.applicationId);
    if (jobTitle === undefined || booking.state !== "open") continue;
    tasks.push({
      kind: "booking",
      applicationId: booking.applicationId,
      jobTitle,
      deadline: booking.expiresAt,
      invitationId: booking.invitationId,
      interviewTitle:
        booking.interviewName || (input.tInterviews ? interviewTypeTitle(input.tInterviews, booking.type) : booking.type),
    });
  }

  for (const interview of input.interviews) {
    const jobTitle = jobTitles.get(interview.applicationId);
    if (jobTitle === undefined || !interviewIsUpcoming(interview, now)) continue;
    tasks.push({
      kind: "interview",
      applicationId: interview.applicationId,
      jobTitle,
      deadline: interview.scheduledAt,
      interview,
    });
  }

  const time = (task: PortalTask) => task.deadline?.getTime() ?? Number.POSITIVE_INFINITY;
  return tasks.sort((a, b) => {
    const [left, right] = [time(a), time(b)];
    return left === right ? KIND_ORDER[a.kind] - KIND_ORDER[b.kind] : left - right;
  });
}
