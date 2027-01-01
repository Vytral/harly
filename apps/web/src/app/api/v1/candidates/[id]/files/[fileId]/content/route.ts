import { findCandidateFileForDownload } from "@/features/candidates/files-service";
import { getHarlyPublicOrigin } from "@/lib/public-origin";
import { buildRouteHandler } from "@/server/api/contracts";
import { getCandidateFileContentContract } from "@/server/api/contracts/candidates";
import { createFileDownloadToken } from "@/server/api/file-download-token";
import { withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const GET = withApi(
  buildRouteHandler(
    getCandidateFileContentContract,
    async ({ params, auth }) => {
      const target = {
        workspaceId: auth.workspaceId,
        candidateId: params.id,
        fileId: params.fileId,
      };
      await findCandidateFileForDownload(target);
      const token = createFileDownloadToken({ ...target, keyId: auth.keyId });
      return new Response(null, {
        status: 302,
        headers: {
          Location: new URL(
            `/api/v1/file-downloads?token=${token}`,
            getHarlyPublicOrigin(),
          ).toString(),
          "Cache-Control": "private, no-store",
          "Referrer-Policy": "no-referrer",
        },
      });
    },
  ),
);
