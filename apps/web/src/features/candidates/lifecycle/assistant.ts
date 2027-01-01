import { aiMessages, db } from "@harly/db";
import { asc, count, inArray, or } from "drizzle-orm";
import "server-only";

import { and, eq, sql } from "drizzle-orm";

import { aiConversationCandidates, aiConversations } from "@harly/db";

import { deleteConversationsForCandidate } from "@/features/ai-chat/data";

import { accessColumns } from "./access-columns";
import { inOrder } from "./access-section";
import { byRetention, cascade, excluded, handled, type AccessSection, type CandidateLifecycle } from "./contract";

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
  // One entry a message, so that one can be left out without the whole chat.
  // What was written only: tool calls and their results are not text.
  accessExport(context) {
    const { workspaceId, candidateId } = context;
    const linked = db
      .select({ id: aiConversationCandidates.conversationId })
      .from(aiConversationCandidates)
      .where(eq(aiConversationCandidates.candidateId, candidateId));
    const chats = db
      .select({ id: aiConversations.id })
      .from(aiConversations)
      .where(
        and(
          eq(aiConversations.workspaceId, workspaceId),
          or(eq(aiConversations.candidateId, candidateId), inArray(aiConversations.id, linked)),
        ),
      );
    const theirs = and(
      eq(aiMessages.workspaceId, workspaceId),
      inArray(aiMessages.conversationId, chats),
      sql`jsonb_path_exists(${aiMessages.parts}, '$[*].text')`,
    );
    const section: AccessSection = {
      key: "assistantChats",
      tables: ["ai_conversations", "ai_messages"],
      async list() {
        const [rows, people] = await Promise.all([
          db
            .select({ id: aiMessages.id, conversationId: aiMessages.conversationId })
            .from(aiMessages)
            .where(theirs)
            .orderBy(asc(aiMessages.conversationId), asc(aiMessages.createdAt), asc(aiMessages.id)),
          db
            .select({ conversationId: aiConversationCandidates.conversationId, total: count() })
            .from(aiConversationCandidates)
            .where(inArray(aiConversationCandidates.conversationId, chats))
            .groupBy(aiConversationCandidates.conversationId),
        ]);
        const shared = new Set(people.filter((row) => Number(row.total) > 1).map((row) => row.conversationId));
        // Free text can name anyone, linked to the chat or not.
        return rows.map((row) => ({
          id: row.id,
          flags: [shared.has(row.conversationId) ? "other_people" : "may_name_others"],
        }));
      },
      async load(ids) {
        if (ids.length === 0) return [];
        const messages = await db
          .select(accessColumns(aiMessages))
          .from(aiMessages)
          .where(and(theirs, inArray(aiMessages.id, [...ids])));
        const conversations = await db
          .select(accessColumns(aiConversations))
          .from(aiConversations)
          .where(inArray(aiConversations.id, messages.map((row) => row.conversationId as string)));
        const byId = new Map(conversations.map((row) => [row.id, row]));
        return inOrder(
          ids,
          // What was said first: the review shows it without scrolling.
          messages.map(({ id, parts, conversationId, ...message }) => ({
            id: String(id),
            fields: {
              text: (Array.isArray(parts) ? (parts as unknown[]) : [])
                .flatMap((part) => (part && typeof part === "object" && "text" in part ? [String(part.text)] : []))
                .join("\n"),
              ...message,
              chat: byId.get(conversationId)?.title,
              userId: byId.get(conversationId)?.userId,
            },
          })),
        );
      },
    };
    return [section];
  },
  async erase({ tx, workspaceId, candidateId }) {
    await deleteConversationsForCandidate(candidateId, workspaceId, tx);
  },
};
