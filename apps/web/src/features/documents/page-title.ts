import "server-only";

import { getDocumentAccess } from "@/features/documents/data";
import { getWorkspaceContext } from "@/features/workspaces/context";
import { can } from "@/features/workspaces/permissions-server";
import { getWorkspaceAiStatus } from "@/lib/ai/config";

/**
 * A document's name for its tab, or null when the viewer may not open it. File
 * names often carry a person's name, so none is used while the workspace hides
 * candidate identities.
 */
export async function getDocumentTitleName(documentId: string): Promise<string | null> {
  if (!(await can("documents:read"))) return null;
  const { organization } = await getWorkspaceContext();
  if ((await getWorkspaceAiStatus(organization.id)).resumeAnonymization) return null;
  return (await getDocumentAccess(documentId))?.document.name ?? null;
}
