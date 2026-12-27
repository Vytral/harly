import "server-only";

import { and, eq, inArray, or, sql } from "drizzle-orm";

import { aiActionReceipts, aiConversationCandidates, aiConversations } from "@harly/db";

import { deleteConversationsForCandidate } from "@/features/ai-chat/data";

import {
  cascade,
  excluded,
  handled,
  type CandidateLifecycle,
  type PayloadSource,
  type RemovalContext,
} from "./contract";
import { keep } from "./values";

const RECEIPTS: PayloadSource = {
  name: "aiActionReceipts",
  table: aiActionReceipts,
  columns: [aiActionReceipts.result],
};

const EXPORT = excluded("teammates' assistant chats");

async function clearReceipts({ tx, mentions }: RemovalContext) {
  await tx
    .update(aiActionReceipts)
    .set({ result: null, updatedAt: keep(aiActionReceipts.updatedAt) })
    .where(mentions(RECEIPTS));
}

/** Assistant chats about the candidate and the results of its actions. */
export const assistantLifecycle: CandidateLifecycle = {
  domain: "assistant",
  tables: {
    ai_conversations: { merge: handled, anonymize: handled, erase: handled, export: EXPORT },
    ai_conversation_candidates: {
      merge: handled,
      anonymize: cascade("ai_conversation_candidates_conversation_id_ai_conversations_id_"),
      erase: cascade("ai_conversation_candidates_candidate_id_candidates_id_fk"),
      export: EXPORT,
    },
    ai_messages: {
      merge: excluded("belongs to a conversation"),
      anonymize: cascade("ai_messages_conversation_id_ai_conversations_id_fk"),
      erase: cascade("ai_messages_conversation_id_ai_conversations_id_fk"),
      export: EXPORT,
    },
    ai_action_receipts: {
      merge: excluded("stored result; it names the merged record, which redirects"),
      anonymize: handled,
      erase: handled,
      export: excluded("results of teammates' actions"),
    },
  },
  payloads: [RECEIPTS],
  async merge({ tx, workspaceId, survivorId, duplicateId }) {
    await tx.update(aiConversations).set({ candidateId: survivorId }).where(and(eq(aiConversations.workspaceId, workspaceId), eq(aiConversations.candidateId, duplicateId)));
    await tx.execute(sql`
      delete from ai_conversation_candidates dup using ai_conversation_candidates kept
      where dup.candidate_id = ${duplicateId} and kept.candidate_id = ${survivorId}
        and dup.conversation_id = kept.conversation_id
    `);
    await tx.update(aiConversationCandidates).set({ candidateId: survivorId }).where(eq(aiConversationCandidates.candidateId, duplicateId));
  },
  async anonymizeExtended(context) {
    const { tx, workspaceId, candidateId } = context;
    await tx.delete(aiConversations).where(
      and(
        eq(aiConversations.workspaceId, workspaceId),
        or(
          eq(aiConversations.candidateId, candidateId),
          inArray(
            aiConversations.id,
            tx
              .select({ id: aiConversationCandidates.conversationId })
              .from(aiConversationCandidates)
              .where(eq(aiConversationCandidates.candidateId, candidateId)),
          ),
        ),
      ),
    );
    await clearReceipts(context);
  },
  async erase(context) {
    await deleteConversationsForCandidate(context.candidateId, context.workspaceId, context.tx);
    await clearReceipts(context);
  },
};
