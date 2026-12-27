import {
  listCandidateFilesForApi,
  uploadCandidateFileForApi,
} from "@/features/candidates/files-service";
import type { ResumeInput } from "@/lib/mcp/tools/candidates/resume-input";
import { buildRouteHandler } from "@/server/api/contracts";
import {
  listCandidateFilesContract,
  uploadCandidateFileContract,
} from "@/server/api/contracts/candidates";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const GET = withApi(
  buildRouteHandler(listCandidateFilesContract, async ({ params, auth }) => {
    const files = await listCandidateFilesForApi({
      workspaceId: auth.workspaceId,
      candidateId: params.id,
    });
    return apiOk(files);
  }),
);

export const POST = withApi(
  buildRouteHandler(
    uploadCandidateFileContract,
    async ({ params, body, auth }) => {
      const { file, created } = await uploadCandidateFileForApi({
        workspaceId: auth.workspaceId,
        candidateId: params.id,
        actorUserId: auth.access.userId,
        upload: body as ResumeInput,
      });
      return apiOk(file, { status: created ? 201 : 200 });
    },
  ),
);
