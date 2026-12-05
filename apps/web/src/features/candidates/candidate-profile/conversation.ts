import type { CandidateMessage } from "./types";

/**
 * Groups a flat message list into threads. Messages inside a thread read
 * oldest first (a conversation), and the threads themselves are ordered by
 * their newest message, newest thread first, whatever order the rows arrive in.
 * A message from before threads existed stands alone.
 */
export function groupIntoConversations(messages: CandidateMessage[]): CandidateMessage[][] {
  const threads = new Map<string, CandidateMessage[]>();
  for (const message of messages) {
    const key = message.threadId ?? `legacy:${message.id}`;
    const group = threads.get(key);
    if (group) group.push(message);
    else threads.set(key, [message]);
  }
  const conversations = Array.from(threads.values()).map((group) =>
    [...group].sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
  );
  return conversations.sort((a, b) =>
    b[b.length - 1]!.createdAt.localeCompare(a[a.length - 1]!.createdAt),
  );
}

export type ConversationStatus =
  | "bounced"
  | "complained"
  | "failed"
  | "unread"
  | "sent"
  | "read";

/**
 * The one state a thread shows. A delivery problem on the latest message comes
 * first, then an unanswered reply from the candidate; only a message the
 * candidate wrote can be "unread" (what the team sent is never unread). A
 * thread that ends with the team's message is "sent"; otherwise it is read.
 */
export function conversationStatus(conversation: CandidateMessage[]): ConversationStatus {
  const last = conversation[conversation.length - 1]!;
  if (last.status === "failed" || last.status === "bounced" || last.status === "complained") {
    return last.status;
  }
  if (conversation.some((message) => message.direction === "inbound" && !message.read)) {
    return "unread";
  }
  return last.direction === "outbound" ? "sent" : "read";
}

/** The name part of a `Name <address>` sender, or the bare address. */
export function senderDisplayName(from: string | null): string | null {
  const value = from?.trim();
  if (!value) return null;
  const named = value.match(/^"?([^"<]+?)"?\s*<[^<>]+>$/);
  return named?.[1]?.trim() || value.replace(/^<|>$/g, "");
}

/** The address a reply to this thread goes to: who wrote last, else who we wrote to. */
export function conversationCounterpart(
  conversation: CandidateMessage[],
  fallback: string,
): string {
  for (let index = conversation.length - 1; index >= 0; index -= 1) {
    const message = conversation[index]!;
    const address =
      message.direction === "inbound"
        ? message.fromEmail?.match(/<([^<>\s]+)>/)?.[1] ?? message.fromEmail
        : message.toEmail;
    if (address?.trim()) return address.trim();
  }
  return fallback;
}
