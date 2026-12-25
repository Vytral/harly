import { simpleParser } from "mailparser";
import { describe, expect, it } from "vitest";

import { isUnstorableMessageError, withoutNulCharacters } from "./message-text";

describe("withoutNulCharacters", () => {
  it("cleans every text of a parsed email and keeps dates and attachments", async () => {
    const raw = [
      "From: Ada <ada@example.test>",
      "To: jobs@example.test",
      "Subject: Hel\0lo",
      "Date: Tue, 10 Mar 2026 10:00:00 +0000",
      "MIME-Version: 1.0",
      'Content-Type: multipart/mixed; boundary="b"',
      "",
      "--b",
      "Content-Type: text/plain",
      "",
      "Bo\0dy",
      "--b",
      "Content-Type: application/octet-stream",
      "Content-Transfer-Encoding: base64",
      "Content-Disposition: attachment; filename=a.bin",
      "",
      "AAEC",
      "--b--",
      "",
    ].join("\r\n");
    const parsed = withoutNulCharacters(await simpleParser(Buffer.from(raw)));

    expect(parsed.subject).toBe("Hello");
    expect(parsed.text?.trim()).toBe("Body");
    expect(parsed.date?.toISOString()).toBe("2026-03-10T10:00:00.000Z");
    // A NUL inside a file is data, not text.
    expect([...parsed.attachments[0]!.content]).toEqual([0, 1, 2]);
  });
});

describe("isUnstorableMessageError", () => {
  it("recognizes a value PostgreSQL refuses, also when wrapped", () => {
    expect(isUnstorableMessageError({ code: "22021" })).toBe(true);
    expect(isUnstorableMessageError(new Error("query failed", { cause: { code: "22P05" } }))).toBe(true);
  });

  it("does not skip mail because of an outage", () => {
    for (const error of [new Error("offline"), { code: "57P01" }, { code: "ECONNREFUSED" }, null]) {
      expect(isUnstorableMessageError(error)).toBe(false);
    }
  });
});
