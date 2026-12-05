import { describe, expect, it } from "vitest";

import {
  conversationCounterpart,
  conversationStatus,
  groupIntoConversations,
  senderDisplayName,
} from "./conversation";
import type { CandidateMessage } from "./types";

function message(overrides: Partial<CandidateMessage> & { id: string }): CandidateMessage {
  return {
    threadId: "thread-a",
    applicationId: null,
    direction: "outbound",
    transport: "provider",
    subject: "Next steps",
    body: "Hello",
    toEmail: "ava@mail.example.net",
    fromEmail: "hiring@careers.example",
    status: "sent",
    read: true,
    authorName: null,
    attachments: [],
    createdAt: "2026-01-01T10:00:00.000Z",
    ...overrides,
  };
}

describe("groupIntoConversations", () => {
  it("reads a thread oldest first and lists the thread with the newest message first", () => {
    const rows = [
      message({ id: "b2", threadId: "b", createdAt: "2026-01-05T10:00:00.000Z" }),
      message({ id: "a2", threadId: "a", direction: "inbound", createdAt: "2026-01-04T10:00:00.000Z" }),
      message({ id: "b1", threadId: "b", createdAt: "2026-01-02T10:00:00.000Z" }),
      message({ id: "a1", threadId: "a", createdAt: "2026-01-01T10:00:00.000Z" }),
    ];
    const grouped = groupIntoConversations(rows);
    expect(grouped.map((group) => group.map((row) => row.id))).toEqual([
      ["b1", "b2"],
      ["a1", "a2"],
    ]);
  });

  it("orders threads by activity even when the rows arrive oldest first", () => {
    const rows = [
      message({ id: "old", threadId: "x", createdAt: "2026-01-01T10:00:00.000Z" }),
      message({ id: "new", threadId: "y", createdAt: "2026-02-01T10:00:00.000Z" }),
    ];
    expect(groupIntoConversations(rows).map((group) => group[0]!.id)).toEqual(["new", "old"]);
  });

  it("keeps a message from before threads existed on its own", () => {
    const grouped = groupIntoConversations([
      message({ id: "l1", threadId: null }),
      message({ id: "l2", threadId: null, createdAt: "2026-01-02T10:00:00.000Z" }),
    ]);
    expect(grouped).toHaveLength(2);
  });
});

describe("conversationStatus", () => {
  it("never shows a message the team sent as unread", () => {
    expect(conversationStatus([message({ id: "1", read: false })])).toBe("sent");
  });

  it("is unread while a reply from the candidate has not been opened", () => {
    expect(
      conversationStatus([
        message({ id: "1" }),
        message({ id: "2", direction: "inbound", read: false, createdAt: "2026-01-02T10:00:00.000Z" }),
      ]),
    ).toBe("unread");
  });

  it("stays unread when the team answers without opening the candidate's reply", () => {
    expect(
      conversationStatus([
        message({ id: "1", direction: "inbound", read: false }),
        message({ id: "2", createdAt: "2026-01-02T10:00:00.000Z" }),
      ]),
    ).toBe("unread");
  });

  it("is read once every reply from the candidate was opened", () => {
    expect(
      conversationStatus([message({ id: "1", direction: "inbound", read: true })]),
    ).toBe("read");
  });

  it("puts a delivery problem on the latest message first", () => {
    expect(
      conversationStatus([
        message({ id: "1", direction: "inbound", read: false }),
        message({ id: "2", status: "bounced", createdAt: "2026-01-02T10:00:00.000Z" }),
      ]),
    ).toBe("bounced");
  });
});

describe("senderDisplayName", () => {
  it("takes the name from a Name <address> sender", () => {
    expect(senderDisplayName('"Ava Thompson" <ava@mail.example.net>')).toBe("Ava Thompson");
    expect(senderDisplayName("Ava Thompson <ava@mail.example.net>")).toBe("Ava Thompson");
  });

  it("falls back to the bare address", () => {
    expect(senderDisplayName("ava@mail.example.net")).toBe("ava@mail.example.net");
    expect(senderDisplayName("<ava@mail.example.net>")).toBe("ava@mail.example.net");
    expect(senderDisplayName(null)).toBeNull();
  });
});

describe("conversationCounterpart", () => {
  it("answers whoever wrote last, using the bare address", () => {
    expect(
      conversationCounterpart(
        [
          message({ id: "1" }),
          message({
            id: "2",
            direction: "inbound",
            fromEmail: "Ava <ava.alt@mail.example.net>",
            createdAt: "2026-01-02T10:00:00.000Z",
          }),
        ],
        "ava@mail.example.net",
      ),
    ).toBe("ava.alt@mail.example.net");
  });

  it("uses the address the team wrote to when only the team wrote", () => {
    expect(conversationCounterpart([message({ id: "1" })], "fallback@example.com")).toBe(
      "ava@mail.example.net",
    );
  });
});
