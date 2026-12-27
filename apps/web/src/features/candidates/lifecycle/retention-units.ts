import "server-only";

import { personOf } from "../retention-copies";
import { clearExtendedCandidateData } from "../retention-team-text";
import type { CandidateLifecycle } from "./contract";

/**
 * Erasure leaves no more behind than anonymization: what is not deleted with
 * the record (automation, AI and API copies, unlinked chats, task notices) is
 * cleared by the retention unit itself. It declares no tables of its own.
 * Runs after the assistant's erasure, which deletes the linked chats whole, and
 * before the automations drop the runs' subject ids.
 */
export const retentionUnitsLifecycle: CandidateLifecycle = {
  domain: "retention-units",
  tables: {},
  async erase({ tx, workspaceId, candidateId, applicationIds, records, relatedIds, payloads }) {
    const ref = { workspaceId, candidateId };
    const person = await personOf(tx, ref, relatedIds);
    await clearExtendedCandidateData(tx, ref, applicationIds, records, relatedIds, payloads, person);
  },
};
