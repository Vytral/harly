import "server-only";

import { ApiError } from "@harly/api";

import { CriteriaError } from "./criteria";

const MESSAGES: Record<CriteriaError["code"], string> = {
  not_found: "Job not found.",
  forbidden: "The member who created this key may not do this.",
  conflict: "The draft changed since you read it. Read the criteria again.",
  no_draft: "This job has no criteria draft.",
  invalid: "Invalid criteria.",
  knockout_needs_required: "Only a required criterion can force a `no` recommendation.",
  unknown_question: "A criterion links to an application question this job does not have.",
};

/** The criteria service's refusals as the API errors clients already know. */
export function criteriaApiError(error: unknown): never {
  if (!(error instanceof CriteriaError)) throw error;
  const message = MESSAGES[error.code];
  switch (error.code) {
    case "not_found":
      throw ApiError.notFound(message);
    case "forbidden":
      throw ApiError.forbidden(message);
    case "conflict":
    case "no_draft":
      throw ApiError.conflict(message);
    default:
      throw ApiError.unprocessable(message, error.details);
  }
}
