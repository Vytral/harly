import "server-only";

import { and, asc, eq, inArray, ne, or, sql } from "drizzle-orm";

import { aiConversationCandidates, aiConversations, aiMessages, candidates, db } from "@harly/db";

import { createNameRedactor, type CandidateIdentity } from "./anonymize";

/**
 * Harly AI chats that refer to an anonymized candidate. A chat about them alone
 * is deleted. A chat that is also about other people keeps the messages that
 * can be shown not to concern them; the rest is replaced, so the chat still
 * opens and continues. When in doubt, the message goes.
 */

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type ChatPerson = {
  /** The candidate's ids and the ids of their records. */
  ids: readonly string[];
  emails: readonly string[];
  phones: readonly string[];
  names: readonly CandidateIdentity[];
};

export type ChatMessage = { role: string; parts: unknown };

export const REMOVED_TEXT = "This message was removed under data retention.";

/** Neutral stand-in the chat screen shows in the reader's language. */
const removedParts = () => [
  { type: "text", text: REMOVED_TEXT, providerMetadata: { harly: { removed: true } } },
];

export function isRemoved(message: ChatMessage): boolean {
  return JSON.stringify(message.parts).includes('"harly":{"removed":true}');
}

/** Words that set people side by side: the other one may be the candidate. */
const COMPARISON =
  /(?<!\p{L})(compar\p{L}*|versus|vs|than|both|either|neither|previous|former|latter|ambos|ambas|anterior|deux|précédente?|beide[n]?|vergleich\p{L}*|vergelijk\p{L}*|vorige|vorherige[n]?)(?!\p{L})/iu;

/** Name words that are also ordinary words: they only count when capitalised. */
const ORDINARY_WORDS = new Set([
  "april", "art", "bill", "grace", "hope", "joy", "june", "mark", "may", "rich", "rose", "summer", "sunny", "will",
]);
const PARTICLES = new Set(["van", "von", "der", "den", "del", "los", "las", "san", "dos", "das", "the"]);

function nameList(person: CandidateIdentity): CandidateIdentity[] {
  const words = [person.firstName, person.lastName]
    .flatMap((part) => (part ?? "").split(/[\s-]+/))
    .filter((word) => word.length >= 3 && !PARTICLES.has(word.toLowerCase()));
  return [person, ...words.map((word) => ({ firstName: word }))];
}

/** Matches names whatever their case, accents or order. */
function nameMatcher(people: readonly CandidateIdentity[]) {
  if (people.length === 0) return () => false;
  const redact = createNameRedactor(people.flatMap(nameList));
  return (text: string) => {
    const capitalised = text.replace(/\p{L}+/gu, (word) =>
      ORDINARY_WORDS.has(word.toLowerCase()) ? word : word[0]!.toUpperCase() + word.slice(1),
    );
    return redact(capitalised) !== capitalised;
  };
}

function strings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (value && typeof value === "object") for (const child of Object.values(value)) strings(child, out);
  return out;
}

const fullName = (person: CandidateIdentity) => [person.firstName, person.lastName].filter(Boolean).join(" ").trim();

/** Whether a text identifies the person, by name, address, phone or record id. */
export function detector(person: ChatPerson, others: readonly ChatPerson[]) {
  const phoneTails = person.phones.map((phone) => phone.replace(/\D/g, "").slice(-8)).filter((tail) => tail.length >= 7);
  const named = nameMatcher(person.names);
  // "Maria Lopez", somebody else in the chat, is not a mention of Maria Garcia.
  const otherFullNames = others
    .flatMap((other) => other.names.map(fullName))
    .filter((name) => name.includes(" ") && !person.names.some((own) => fullName(own).toLowerCase() === name.toLowerCase()));

  return (text: string) => {
    const lower = text.toLowerCase();
    if (person.ids.some((id) => lower.includes(id.toLowerCase()))) return true;
    if (person.emails.some((email) => lower.includes(email.toLowerCase()))) return true;
    if ((text.match(/\+?\d[\d\s().-]{5,}\d/g) ?? []).some((run) => phoneTails.some((tail) => run.replace(/\D/g, "").endsWith(tail)))) {
      return true;
    }
    let rest = text;
    for (const name of otherFullNames) {
      rest = rest.replace(new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu"), " ");
    }
    return named(rest);
  };
}

/** Whether a text identifies one of the other people, by something ours does not share. */
function otherDetector(person: ChatPerson, others: readonly ChatPerson[]) {
  const ownWords = new Set(
    person.names.flatMap((name) => fullName(name).toLowerCase().split(/[\s-]+/)),
  );
  const unshared = others.flatMap((other) =>
    other.names.flatMap((name) => {
      const first = name.firstName ?? "";
      const last = name.lastName ?? "";
      return [
        name,
        ...[first, last].filter((word) => word.length >= 3 && !ownWords.has(word.toLowerCase())).map((word) => ({ firstName: word })),
      ];
    }),
  );
  const named = nameMatcher(unshared);
  const ids = others.flatMap((other) => other.ids);
  return (text: string) =>
    ids.some((id) => text.includes(id)) ||
    others.some((other) => other.emails.some((email) => text.toLowerCase().includes(email.toLowerCase()))) ||
    named(text);
}

/**
 * The indexes of the messages to remove. `fromTheStart` is for a chat opened
 * from the candidate's profile, or one whose candidate can no longer be named:
 * then no message is assumed to be about something else.
 */
export function messagesConcerning(
  messages: readonly ChatMessage[],
  person: ChatPerson,
  others: readonly ChatPerson[],
  fromTheStart: boolean,
): Set<number> {
  const concerns = detector(person, others);
  const namesOther = otherDetector(person, others);
  const texts = messages.map((message) => strings(message.parts).join("\n"));
  const traced = texts.map(concerns);
  const first = fromTheStart ? 0 : traced.indexOf(true);
  const remove = new Set<number>();
  messages.forEach((message, index) => {
    if (traced[index]) return void remove.add(index);
    if (first < 0) return;
    let question = index;
    while (question >= 0 && messages[question]!.role !== "user") question -= 1;
    if (index > first || fromTheStart) {
      // After the candidate came up, only a message clearly about someone else stays.
      const answersOther = question >= 0 && question !== index && !traced[question] && namesOther(texts[question]!);
      const comparing = COMPARISON.test(texts[index]!) || (answersOther && COMPARISON.test(texts[question]!));
      if (comparing || (!namesOther(texts[index]!) && !answersOther)) remove.add(index);
      return;
    }
    // The question that led to an answer about them.
    if (message.role === "user") {
      let next = index + 1;
      while (next < messages.length && messages[next]!.role !== "user") {
        if (traced[next] && !namesOther(texts[index]!)) return void remove.add(index);
        next += 1;
      }
    }
  });
  return remove;
}

export function withoutPerson<T extends ChatMessage>(messages: readonly T[], remove: Set<number>): T[] {
  return messages.map((message, index) => (remove.has(index) ? { ...message, parts: removedParts() } : message));
}

async function chatPeople(tx: Tx, workspaceId: string, ids: readonly string[]): Promise<ChatPerson[]> {
  if (ids.length === 0) return [];
  const rows = await tx
    .select({
      id: candidates.id,
      firstName: candidates.firstName,
      lastName: candidates.lastName,
      email: candidates.email,
      phone: candidates.phone,
      anonymizedAt: candidates.anonymizedAt,
    })
    .from(candidates)
    .where(and(eq(candidates.workspaceId, workspaceId), inArray(candidates.id, [...ids])));
  return rows.map((row) => ({
    ids: [row.id],
    // "Redacted Candidate" is not a name that shows a message is about them.
    emails: row.anonymizedAt ? [] : [row.email],
    phones: row.anonymizedAt || !row.phone ? [] : [row.phone],
    names: row.anonymizedAt ? [] : [{ firstName: row.firstName, lastName: row.lastName }],
  }));
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

/** Other candidates of the workspace whose id appears in the messages. */
async function candidatesNamedIn(
  tx: Tx,
  ref: { candidateId: string; workspaceId: string },
  messages: readonly ChatMessage[],
): Promise<string[]> {
  const ids = [...new Set(JSON.stringify(messages.map((message) => message.parts)).toLowerCase().match(UUID) ?? [])];
  if (ids.length === 0) return [];
  const rows = await tx
    .select({ id: candidates.id })
    .from(candidates)
    .where(
      and(
        eq(candidates.workspaceId, ref.workspaceId),
        inArray(candidates.id, ids),
        ne(candidates.id, ref.candidateId),
      ),
    );
  return rows.map((row) => row.id);
}

/**
 * Idempotent: the candidate's link goes with the first pass. `foundIn` are
 * conversations that hold their ids without being linked to them.
 */
export async function clearCandidateChats(
  tx: Tx,
  ref: { candidateId: string; workspaceId: string },
  person: ChatPerson,
  foundIn: readonly string[],
): Promise<void> {
  const linked = tx
    .select({ id: aiConversationCandidates.conversationId })
    .from(aiConversationCandidates)
    .where(eq(aiConversationCandidates.candidateId, ref.candidateId));
  const conversations = await tx
    .select({ id: aiConversations.id, title: aiConversations.title, candidateId: aiConversations.candidateId })
    .from(aiConversations)
    .where(
      and(
        eq(aiConversations.workspaceId, ref.workspaceId),
        or(
          eq(aiConversations.candidateId, ref.candidateId),
          inArray(aiConversations.id, linked),
          foundIn.length > 0
            ? inArray(aiConversations.id, tx.select({ id: aiMessages.conversationId }).from(aiMessages).where(inArray(aiMessages.id, [...foundIn])))
            : sql`false`,
        ),
      ),
    )
    .for("update");

  for (const conversation of conversations) {
    const links = await tx
      .select({ id: aiConversationCandidates.candidateId })
      .from(aiConversationCandidates)
      .where(
        and(
          eq(aiConversationCandidates.conversationId, conversation.id),
          ne(aiConversationCandidates.candidateId, ref.candidateId),
        ),
      );
    const otherIds = new Set(links.map((row) => row.id));
    if (conversation.candidateId && conversation.candidateId !== ref.candidateId) otherIds.add(conversation.candidateId);

    const messages = await tx
      .select({ id: aiMessages.id, role: aiMessages.role, parts: aiMessages.parts })
      .from(aiMessages)
      .where(eq(aiMessages.conversationId, conversation.id))
      // Messages saved together share a time; the table order is what the screen shows.
      .orderBy(asc(aiMessages.createdAt), sql`ctid`);
    // Chats saved before every candidate was linked, or about one who was in the
    // trash then, name the others only in their messages.
    for (const id of await candidatesNamedIn(tx, ref, messages)) {
      // A duplicate merged into them is them.
      if (!person.ids.includes(id)) otherIds.add(id);
    }
    if (otherIds.size === 0) {
      await tx.delete(aiConversations).where(eq(aiConversations.id, conversation.id));
      continue;
    }
    const others = await chatPeople(tx, ref.workspaceId, [...otherIds]);
    // Without a name (an earlier anonymization erased it) nothing can be ruled out.
    const fromTheStart = conversation.candidateId === ref.candidateId || person.names.length === 0;
    const remove = messagesConcerning(messages, person, others, fromTheStart);
    // Rewriting rows moves them, so give each its own microsecond to keep the order.
    for (const [index, message] of messages.entries()) {
      await tx
        .update(aiMessages)
        .set({
          createdAt: sql`${aiMessages.createdAt} + make_interval(secs => ${index}::int * 0.000001)`,
          ...(remove.has(index) ? { parts: removedParts() } : {}),
        })
        .where(eq(aiMessages.id, message.id));
    }

    // The title is the start of the first question.
    const firstQuestion = messages.findIndex((message) => message.role === "user");
    const titleConcerns =
      conversation.title !== null &&
      (remove.has(firstQuestion) || detector(person, others)(conversation.title));
    await tx
      .update(aiConversations)
      .set({
        ...(conversation.candidateId === ref.candidateId ? { candidateId: null } : {}),
        ...(titleConcerns ? { title: null } : {}),
        updatedAt: sql`${aiConversations.updatedAt}`,
      })
      .where(eq(aiConversations.id, conversation.id));
    await tx
      .delete(aiConversationCandidates)
      .where(
        and(
          eq(aiConversationCandidates.conversationId, conversation.id),
          eq(aiConversationCandidates.candidateId, ref.candidateId),
        ),
      );
  }
}
