import "server-only";

import { z } from "zod";

import { defineMcpTool, McpToolError, type McpToolDefinition } from "../types";

/** Loaded when a tool runs: listing the tools must not load the database. */
async function imports<T>(work: (api: typeof import("@/features/imports/api"), service: typeof import("@/features/imports/service")) => Promise<T>) {
  const [api, service, { ImportError }] = await Promise.all([
    import("@/features/imports/api"),
    import("@/features/imports/service"),
    import("@/features/imports/errors"),
  ]);
  try {
    return await work(api, service);
  } catch (error) {
    if (error instanceof ImportError) throw new McpToolError("Import not found, or outside your access.", "not_found");
    throw error;
  }
}

const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

export const importsTools: McpToolDefinition[] = [
  defineMcpTool({
    name: "imports_list",
    title: "List imports",
    description:
      "Where candidate imports stand, newest first: source, status, counts and error codes. Never files, credentials or the people imported. Starting an import is done in Harly.",
    group: "imports",
    scope: "candidates:read",
    permission: "candidates:edit",
    annotations: READ,
    input: z.object({ limit: z.number().int().min(1).max(50).default(20).describe("How many to return.") }),
    async run(input, ctx) {
      return imports(async (api) => {
        const page = await api.pageImports({ workspaceId: ctx.workspaceId, userId: ctx.userId }, { limit: input.limit });
        return { imports: page.items.map(api.presentImport), hasMore: page.next !== null };
      });
    },
  }),
  defineMcpTool({
    name: "imports_get",
    title: "Get an import",
    description: "Where one candidate import stands: status, phase, counts and error code. Get ids from imports_list.",
    group: "imports",
    scope: "candidates:read",
    permission: "candidates:edit",
    annotations: READ,
    input: z.object({ importId: z.uuid().describe("Import id from imports_list.") }),
    async run(input, ctx) {
      return imports(async (api, service) =>
        api.presentImport(await service.getImportRun({ workspaceId: ctx.workspaceId, userId: ctx.userId }, input.importId)),
      );
    },
  }),
];
