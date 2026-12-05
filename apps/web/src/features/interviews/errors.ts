import { ApiError } from "@harly/api";

/**
 * Why an interview change was refused. The dashboard maps a code to a
 * translated message; REST maps it to an HTTP status.
 */
export type InterviewErrorCode =
  | "not_found"
  | "application_not_found"
  | "application_closed"
  | "candidate_inactive"
  | "not_a_member"
  | "interviewer_not_a_member"
  | "time_in_past"
  | "interviewer_conflict"
  | "not_scheduled"
  | "stale";

const API_MESSAGES: Record<InterviewErrorCode, { status: "notFound" | "unprocessable" | "conflict" | "forbidden"; message: string }> = {
  not_found: { status: "notFound", message: "Interview not found." },
  application_not_found: {
    status: "unprocessable",
    message: "Application must belong to the candidate in this workspace.",
  },
  application_closed: {
    status: "unprocessable",
    message: "The application is rejected, hired or withdrawn, so no interview can be scheduled.",
  },
  candidate_inactive: {
    status: "unprocessable",
    message: "The candidate or job for this interview is no longer active.",
  },
  not_a_member: { status: "forbidden", message: "User is not a member of this workspace." },
  interviewer_not_a_member: {
    status: "forbidden",
    message: "User is not a member of this workspace.",
  },
  time_in_past: { status: "unprocessable", message: "Interview time must be in the future." },
  interviewer_conflict: {
    status: "conflict",
    message: "This interviewer already has an overlapping interview.",
  },
  not_scheduled: { status: "conflict", message: "Only scheduled interviews can be changed." },
  stale: {
    status: "conflict",
    message: "Interview changed while it was being updated; retry request.",
  },
};

export class InterviewServiceError extends Error {
  readonly code: InterviewErrorCode;

  constructor(code: InterviewErrorCode) {
    super(API_MESSAGES[code].message);
    this.name = "InterviewServiceError";
    this.code = code;
  }

  toApiError(): ApiError {
    const { status, message } = API_MESSAGES[this.code];
    return ApiError[status](message);
  }
}

/** Run a service call for a REST handler: service errors become API errors. */
export async function asApiError<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof InterviewServiceError) throw error.toApiError();
    throw error;
  }
}
