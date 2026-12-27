import "server-only";

import { and, eq, sql } from "drizzle-orm";

import { aiConversationCandidates, aiConversations } from "@harly/db";

import { deleteConversationsForCandidate } from "@/features/ai-chat/data";

import { byRetention, cascade, excluded, handled, type CandidateLifecycle } from "./contract";

const EXPORT = excluded("teammates' assistant chats");

/**
 * Assistant chats about the candidate and the results of its actions.
 * Anonymization cleans shared chats message by message (`retention-chats.ts`);
 * erasure deletes the chats linked to the candidate.
 */
export const assistantLifecycle: CandidateLifecycle = {
  domain: "assistant",
  tables: {
    ai_conversations: { merge: handled, anonymize: byRetention, erase: handled, export: EXPORT },
    ai_conversation_candidates: {
      merge: handled,
      anonymize: byRetention,
      erase: cascade("ai_conversation_candidates_candidate_id_candidates_id_fk"),
      export: EXPORT,
    },
    ai_messages: {
      merge: excluded("belongs to a conversation"),
      anonymize: byRetention,
      erase: cascade("ai_messages_conversation_id_ai_conversations_id_fk"),
      export: EXPORT,
    },
    ai_action_receipts: {
      merge: excluded("stored result; it names the merged record, which redirects"),
      anonymize: byRetention,
      erase: handled,
      export: excluded("results of teammates' actions"),
    },
  },
  async merge({ tx, workspaceId, survivorId, duplicateId }) {
    await tx.update(aiConversations).set({ candidateId: survivorId }).where(and(eq(aiConversations.workspaceId, workspaceId), eq(aiConversations.candidateId, duplicateId)));
    await tx.execute(sql`
      delete from ai_conversation_candidates dup using ai_conversation_candidates kept
      where dup.candidate_id = ${duplicateId} and kept.candidate_id = ${survivorId}
        and dup.conversation_id = kept.conversation_id
    `);
    await tx.update(aiConversationCandidates).set({ candidateId: survivorId }).where(eq(aiConversationCandidates.candidateId, duplicateId));
  },
  async erase({ tx, workspaceId, candidateId }) {
    await deleteConversationsForCandidate(candidateId, workspaceId, tx);
  },
};
