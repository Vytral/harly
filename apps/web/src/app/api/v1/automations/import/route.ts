import { importWorkflow, previewImport } from "@/features/automations/portability/data";
import type { Mapping } from "@/features/automations/portability/types";
import { assertNotDemo } from "@/features/demo/assert-not-demo";
import { buildRouteHandler } from "@/server/api/contracts";
import { importAutomationContract } from "@/server/api/contracts/automations";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const POST = withApi(
  buildRouteHandler(importAutomationContract, async ({ body, auth }) => {
    const { content, mapping, preview } = body as { content: string; mapping?: Mapping; preview?: boolean };
    if (preview) return apiOk(await previewImport(auth.access, content));
    assertNotDemo();
    return apiOk(await importWorkflow(auth.access, content, mapping ?? {}), { status: 201 });
  }),
);
