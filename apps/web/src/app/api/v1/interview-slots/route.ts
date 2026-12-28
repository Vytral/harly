import type { z } from "zod";

import { slotsForApi } from "@/features/scheduling/api";
import { schedulingContext } from "@/features/scheduling/api-route";
import { buildRouteHandler } from "@/server/api/contracts";
import { listInterviewSlotsContract } from "@/server/api/contracts/interview-scheduling";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const POST = withApi(
  buildRouteHandler(listInterviewSlotsContract, async ({ body, auth }) =>
    apiOk(await slotsForApi(schedulingContext(auth), body as z.infer<typeof listInterviewSlotsContract.requestBody>)),
  ),
);
