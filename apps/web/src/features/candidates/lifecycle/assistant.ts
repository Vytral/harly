import { aiMessages, db } from "@harly/db";
import { asc, count, inArray, or } from "drizzle-orm";
import { listedSection, version } from "./access-section";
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
    ai_conversations: { merge: handled, anonymize: byRetention, erase: handled, export: EXPORT, accessExport: handled },
    ai_conversation_candidates: {
      merge: handled,
      anonymize: byRetention,
      erase: cascade("ai_conversation_candidates_candidate_id_candidates_id_fk"),
      export: EXPORT,
      accessExport: excluded("links between chats and candidates; the chats are exported"),
    },
    ai_messages: {
      merge: excluded("belongs to a conversation"),
      anonymize: byRetention,
      erase: cascade("ai_messages_conversation_id_ai_conversations_id_fk"),
      export: EXPORT,
      accessExport: handled,
    },
    ai_action_receipts: {
      merge: excluded("stored result; it names the merged record, which redirects"),
      anonymize: byRetention,
      erase: handled,
      export: excluded("results of teammates' actions"),
      accessExport: excluded("derived: stored results of actions whose records are exported"),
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
  accessExport(context) {
    const { workspaceId, candidateId } = context;
    return [
      listedSection(context, "assistantChats", ["ai_conversations", "ai_messages"], async () => {
        const linked = db
          .select({ id: aiConversationCandidates.conversationId })
          .from(aiConversationCandidates)
          .where(eq(aiConversationCandidates.candidateId, candidateId));
        const chats = await db
          .select()
          .from(aiConversations)
          .where(
            and(
              eq(aiConversations.workspaceId, workspaceId),
              or(eq(aiConversations.candidateId, candidateId), inArray(aiConversations.id, linked)),
            ),
          )
          .orderBy(asc(aiConversations.createdAt), asc(aiConversations.id));
        if (chats.length === 0) return [];
        const ids = chats.map((chat) => chat.id);
        const [messages, people] = await Promise.all([
          db
            .select({ conversationId: aiMessages.conversationId, role: aiMessages.role, parts: aiMessages.parts, createdAt: aiMessages.createdAt })
            .from(aiMessages)
            .where(and(eq(aiMessages.workspaceId, workspaceId), inArray(aiMessages.conversationId, ids)))
            .orderBy(asc(aiMessages.createdAt), asc(aiMessages.id)),
          db
            .select({ conversationId: aiConversationCandidates.conversationId, total: count() })
            .from(aiConversationCandidates)
            .where(inArray(aiConversationCandidates.conversationId, ids))
            .groupBy(aiConversationCandidates.conversationId),
        ]);
        const shared = new Set(people.filter((row) => Number(row.total) > 1).map((row) => row.conversationId));
        return chats.map((chat) => ({
          id: chat.id,
          version: version(chat.lastMessageAt ?? chat.updatedAt),
          flags: shared.has(chat.id) ? ["other_people" as const] : [],
          fields: {
            title: chat.title,
            userId: chat.userId,
            createdAt: chat.createdAt,
            // What was written; tool calls and their results are left out.
            messages: messages
              .filter((message) => message.conversationId === chat.id)
              .map((message) => ({
                role: message.role,
                at: message.createdAt,
                text: (Array.isArray(message.parts) ? message.parts : [])
                  .flatMap((part) => (part && typeof part === "object" && "text" in part ? [String(part.text)] : []))
                  .join("\n"),
              })),
          },
        }));
      }),
    ];
  },
  async erase({ tx, workspaceId, candidateId }) {
    await deleteConversationsForCandidate(candidateId, workspaceId, tx);
  },
};
