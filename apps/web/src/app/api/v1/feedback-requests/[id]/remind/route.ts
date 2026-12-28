import { ApiError } from "@harly/api";

import { remindFeedbackNow } from "@/features/feedback/remind";
import { buildRouteHandler } from "@/server/api/contracts";
import { remindFeedbackRequestContract } from "@/server/api/contracts/recruiter";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

const REFUSALS = {
  notAllowed: () => ApiError.forbidden("You do not have permission to remind this reviewer."),
  notFound: () => ApiError.notFound("Feedback request not found."),
  recently: () => ApiError.conflict("This reviewer was reminded less than a day ago."),
  spent: () => ApiError.conflict("This request has had every reminder."),
  unreachable: () => ApiError.unprocessable("This reviewer cannot be reached."),
  error: () => ApiError.internal("The reminder could not be sent."),
};

export const POST = withApi(
  buildRouteHandler(remindFeedbackRequestContract, async ({ params, auth }) => {
    const result = await remindFeedbackNow(auth.access, params.id!);
    if (!result.ok) throw REFUSALS[result.reason]();
    return apiOk({ reminderCount: result.reminderCount, remindedAt: result.remindedAt });
  }),
);
