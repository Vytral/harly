import { decodeCursor, paginate, parseLimit } from "@harly/api";
import type { z } from "zod";

import { createInvitationForApi, listInvitationsForApi, presentInvitation } from "@/features/scheduling/api";
import { linkAccess, schedulingContext } from "@/features/scheduling/api-route";
import { buildRouteHandler } from "@/server/api/contracts";
import {
  createInterviewInvitationContract,
  listInterviewInvitationsContract,
} from "@/server/api/contracts/interview-scheduling";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const GET = withApi(
  buildRouteHandler(listInterviewInvitationsContract, async ({ query, auth }) => {
    const { cursor, limit: asked, ...filter } = query as z.infer<
      typeof listInterviewInvitationsContract.parameters.query
    >;
    const limit = asked ?? parseLimit(null);
    const rows = await listInvitationsForApi(schedulingContext(auth), filter, {
      limit,
      cursor: decodeCursor(cursor ?? null),
    });
    const { items, meta } = paginate(rows, limit, (row) => ({ createdAt: row.createdAt.toISOString(), id: row.id }));
    const access = linkAccess(auth);
    return apiOk(
      items.map((row) => presentInvitation(row, access)),
      { pagination: meta },
    );
  }),
);

export const POST = withApi(
  buildRouteHandler(createInterviewInvitationContract, async ({ body, auth }) => {
    const { record, created } = await createInvitationForApi(
      schedulingContext(auth),
      body as z.infer<typeof createInterviewInvitationContract.requestBody>,
    );
    return apiOk(presentInvitation(record, linkAccess(auth)), { status: created ? 201 : 200 });
  }),
);
