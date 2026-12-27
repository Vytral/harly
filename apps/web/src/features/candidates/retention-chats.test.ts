import { describe, expect, it, vi } from "vitest";

vi.mock("@harly/db", () => ({ aiConversationCandidates: {}, aiConversations: {}, aiMessages: {}, candidates: {}, db: {} }));

import { messagesConcerning, type ChatPerson } from "./retention-chats";

const person = (firstName: string, lastName: string, extra: Partial<ChatPerson> = {}): ChatPerson => ({
  ids: [],
  emails: [],
  phones: [],
  names: [{ firstName, lastName }],
  ...extra,
});
const ask = (text: string) => ({ role: "user", parts: [{ type: "text", text }] });

/** Whether one message, on its own, is taken to concern the person. */
const concerns = (text: string, subject: ChatPerson, others: ChatPerson[] = []) =>
  messagesConcerning([ask(text)], subject, others, false).size === 1;

describe("which chat messages concern a candidate", () => {
  const maria = person("María", "García López", {
    ids: ["4f9d2c1a-0000-4000-8000-000000000001"],
    emails: ["maria.garcia@example.test"],
    phones: ["+34 600 123 456"],
  });

  it.each([
    "What about maria?",
    "MARÍA GARCÍA LÓPEZ applied",
    "García López, María",
    "ask garcia about it",
    "Lopez wants more",
    "Maria's salary",
    "write to Maria.Garcia@example.test",
    "call 600-123-456",
    "open /dashboard/candidates/4f9d2c1a-0000-4000-8000-000000000001",
  ])("removes %s", (text) => {
    expect(concerns(text, maria)).toBe(true);
  });

  it.each(["How many jobs are open?", "Summarise the marketing pipeline", "The offer is 600 a day"])("keeps %s", (text) => {
    expect(concerns(text, maria)).toBe(false);
  });

  it("does not take another candidate's full name for a shared first name", () => {
    const other = person("Maria", "Santos");
    expect(concerns("Maria Santos is ready", maria, [other])).toBe(false);
    // The first name alone could be either of them.
    expect(concerns("Maria is ready", maria, [other])).toBe(true);
  });

  it("counts a name that is also an ordinary word only when capitalised", () => {
    const will = person("Will", "Turner");
    expect(concerns("will this job close soon?", will)).toBe(false);
    expect(concerns("Is Will available?", will)).toBe(true);
    expect(concerns("turner is available", will)).toBe(true);
  });

  it("removes a comparison that may include them, even naming only the other", () => {
    const messages = [ask("Tell me about maria"), ask("Is Tomas Ferreira stronger than her?"), ask("And Tomas Ferreira's notice period?")];
    expect([...messagesConcerning(messages, maria, [person("Tomas", "Ferreira")], false)]).toEqual([0, 1]);
  });

  it("treats a chat opened from their profile as about them until another person is named", () => {
    const messages = [ask("Summarise this candidate"), ask("How is Tomas Ferreira?")];
    expect([...messagesConcerning(messages, maria, [person("Tomas", "Ferreira")], true)]).toEqual([0]);
  });
});
