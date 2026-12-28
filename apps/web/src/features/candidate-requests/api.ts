import "server-only";

import { ApiError } from "@harly/api";

import type { OfferRequestItem, AnswerOfferRequestFailure } from "./staff";

/** A request as REST and MCP show it. */
export function serializeOfferRequest(request: OfferRequestItem) {
  const { id, kind, status, offerId, applicationId, candidateId, jobId } = request;
  const { requestedDay, note, typedName, answer, decidedAt, createdAt } = request;
  return { id, kind, status, offerId, applicationId, candidateId, jobId, requestedDay, note, typedName, answer, decidedAt, createdAt };
}

export function offerRequestApiError(reason: AnswerOfferRequestFailure, code?: string): ApiError {
  switch (reason) {
    case "forbidden":
      return ApiError.forbidden("This needs the offers:manage permission, and offers:decide to confirm an acceptance.");
    case "notFound":
      return ApiError.notFound("Request not found.");
    case "notOpen":
      return ApiError.conflict("This request is no longer waiting for an answer.");
    case "busy":
      return ApiError.conflict("Someone else is answering this request.");
    case "rejectionPending":
      return ApiError.conflict("The application was rejected: this request can only be declined or replied to.");
    case "messageRequired":
      return ApiError.unprocessable("A message is required.");
    case "dateRequired":
      return ApiError.unprocessable("A respond-by day is required.");
    case "signed":
      return ApiError.conflict("The candidate has already signed this offer.");
    case "signingUnavailable":
      return ApiError.conflict("The signature status could not be checked. Try again.");
    case "expired":
      return ApiError.conflict("This offer has expired. Extend its deadline first.");
    case "refused":
      return ApiError.conflict(`The offer refused this answer (${code ?? "unknown"}).`);
  }
}
