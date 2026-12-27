import { beforeAll, describe, expect, it } from "vitest";

import {
  DRAFT_COOKIE_SECONDS,
  readDraftHandle,
  readOpenTicket,
  signDraftHandle,
  signOpenTicket,
} from "./proof";

beforeAll(() => {
  process.env.BETTER_AUTH_SECRET ??= "test-only-secret";
});

describe("draft proofs", () => {
  it("binds a handle to its draft, job and address", () => {
    const handle = signDraftHandle("d1", "job", "A@example.test");
    expect(readDraftHandle(handle, "job", "a@example.test")).toBe("d1");
    expect(readDraftHandle(handle, "job", "b@example.test")).toBeNull();
    expect(readDraftHandle(handle, "other", "a@example.test")).toBeNull();
    expect(readDraftHandle(handle.replace("d1", "d2"), "job", "a@example.test")).toBeNull();
  });

  it("opens one draft of one job for a short while, and is not a handle", () => {
    const ticket = signOpenTicket("d1", "job", 0);
    expect(readOpenTicket(ticket, "job", 1)).toBe("d1");
    expect(readOpenTicket(ticket, "other", 1)).toBeNull();
    expect(readOpenTicket(ticket, "job", DRAFT_COOKIE_SECONDS * 1000)).toBeNull();
    expect(readOpenTicket(signDraftHandle("d1", "job", "a@example.test"), "job", 1)).toBeNull();
    expect(readOpenTicket(undefined, "job")).toBeNull();
  });
});
