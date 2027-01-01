import { ApiError } from "@harly/api";

export type WebhookRefusalReason =
  | "unknownJob"
  | "rotationInProgress"
  | "notSubscribed"
  | "bodyRemoved"
  | "subjectErased"
  | "endpointOff";

/** An API error the dashboard can also say in the reader's language. */
export class WebhookRefusal extends ApiError {
  constructor(
    readonly reason: WebhookRefusalReason,
    error: ApiError,
  ) {
    super(error.code, error.message);
  }
}
