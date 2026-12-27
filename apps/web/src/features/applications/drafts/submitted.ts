import "server-only";

import { createLogger } from "@/lib/logger";

import { readDraftHandle } from "./proof";
import { deleteDraft, deleteDraftsOfAddress } from "./server";

const log = createLogger("application-drafts");

/**
 * After a submission. A new application ends every saved copy of its address.
 * A repeated one proves nothing about who is typing, so only the copy this
 * browser saved goes. Never fails the submission: expiry deletes what stays.
 */
export async function clearDraftsAfterSubmit(input: {
  workspaceId: string;
  jobId: string;
  email: string;
  handle: unknown;
  created: boolean;
}): Promise<void> {
  try {
    if (input.created) {
      await deleteDraftsOfAddress(input.workspaceId, input.jobId, input.email);
      return;
    }
    const own = readDraftHandle(input.handle, input.jobId, input.email);
    if (own) await deleteDraft(input.workspaceId, own);
  } catch (error) {
    log.error({ error }, "application drafts were not deleted after a submission");
  }
}
