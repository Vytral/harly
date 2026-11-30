import {
  deleteJobForApi,
  getJobForApi,
  serializeJob,
  serializeJobForKey,
  updateJobForApi,
} from "@/features/jobs/service";
import { requireOperation, requireScope } from "@/server/api/auth";
import { withApi, apiOk } from "@/server/api/respond";
import { buildRouteHandler } from "@/server/api/contracts";
import {
  deleteJobContract,
  getJobContract,
  updateJobContract,
} from "@/server/api/contracts/jobs";
import { jobUpdateSchema } from "@/server/api/schemas";

export const runtime = "nodejs";

export const GET = withApi(
  buildRouteHandler(getJobContract, async ({ params, auth }) => {
    const job = await getJobForApi({
      workspaceId: auth.workspaceId,
      jobId: params.id,
      publicOnly: auth.type === "publishable",
    });
    return apiOk(serializeJobForKey(job, auth.type));
  }),
);

export const PATCH = withApi(
  buildRouteHandler(updateJobContract, async ({ params, body, auth }) => {
    const values = jobUpdateSchema.parse(body);
    // Setting a job open is publishing it, whichever route does it.
    if (values.status === "open") {
      requireScope(auth, "jobs:publish");
      requireOperation(auth, "job.publish");
    }
    const job = await updateJobForApi({
      workspaceId: auth.workspaceId,
      jobId: params.id,
      values,
    });
    return apiOk(serializeJob(job));
  }),
);

export const DELETE = withApi(
  buildRouteHandler(deleteJobContract, async ({ params, auth }) => {
    await deleteJobForApi({ workspaceId: auth.workspaceId, jobId: params.id });
    return apiOk({ success: true });
  }),
);
