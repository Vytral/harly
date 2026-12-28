import { ApiError } from "@harly/api";
import type { z } from "zod";

import { listFeedback } from "@/features/feedback/data";
import { feedbackViews } from "@/features/feedback/shared";
import { buildRouteHandler } from "@/server/api/contracts";
import { listFeedbackRequestsContract } from "@/server/api/contracts/recruiter";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const GET = withApi(
  buildRouteHandler(listFeedbackRequestsContract, async ({ query, auth }) => {
    const q = query as z.infer<typeof listFeedbackRequestsContract.parameters.query>;
    const view = q.view ?? feedbackViews(auth.access.permissions)[0];
    if (!view) throw ApiError.forbidden("You do not have permission to see these requests.");
    const limit = q.limit ?? 50;
    const page = await listFeedback(
      auth.access,
      {
        view,
        overdue: q.overdue === "true",
        jobId: q.jobId ?? null,
        reviewerId: view === "owed" ? null : (q.reviewerId ?? null),
      },
      { cursor: q.cursor, limit },
    );
    // Cancelling is offered on screen only.
    const items = page.rows.map((row) => ({ ...row, canCancel: undefined }));
    return apiOk(items, {
      pagination: { hasMore: page.nextCursor !== null, limit, nextCursor: page.nextCursor },
    });
  }),
);
