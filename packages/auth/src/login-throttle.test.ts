import { APIError } from "better-auth/api";
import { describe, expect, it, vi } from "vitest";

vi.mock("@harly/db", () => ({ db: {}, rateLimitBuckets: {} }));

import {
  LOGIN_FAILURE_LIMIT,
  assertLoginNotLocked,
  loginFailureKey,
  trackLoginOutcome,
  type LoginFailureStore,
} from "./login-throttle";

function memoryStore() {
  const counts = new Map<string, number>();
  const store: LoginFailureStore = {
    count: async (key) => counts.get(key) ?? 0,
    record: async (key) => void counts.set(key, (counts.get(key) ?? 0) + 1),
    clear: async (key) => void counts.delete(key),
  };
  return { store, counts };
}

const wrongPassword = new APIError("UNAUTHORIZED", { message: "Invalid email or password" });

describe("per-account login throttle", () => {
  it("keys case-insensitively on a hash, never the raw email", () => {
    expect(loginFailureKey("Ada@Example.com")).toBe(loginFailureKey(" ada@example.com "));
    expect(loginFailureKey("ada@example.com")).not.toContain("ada");
  });

  it("locks the account after the failure budget regardless of source IP", async () => {
    const { store } = memoryStore();
    const input = { path: "/sign-in/email", body: { email: "ada@example.com" } };
    for (let i = 0; i < LOGIN_FAILURE_LIMIT; i += 1) {
      await assertLoginNotLocked(input, store);
      await trackLoginOutcome({ ...input, returned: wrongPassword }, store);
    }
    await expect(assertLoginNotLocked(input, store)).rejects.toMatchObject({ status: "TOO_MANY_REQUESTS" });
    // A different account is unaffected.
    await expect(
      assertLoginNotLocked({ path: "/sign-in/email", body: { email: "bob@example.com" } }, store),
    ).resolves.toBeUndefined();
  });

  it("clears the counter on a successful sign-in", async () => {
    const { store, counts } = memoryStore();
    const input = { path: "/sign-in/email", body: { email: "ada@example.com" } };
    await trackLoginOutcome({ ...input, returned: wrongPassword }, store);
    expect(counts.size).toBe(1);
    await trackLoginOutcome({ ...input, returned: { token: "t" } }, store);
    expect(counts.size).toBe(0);
  });

  it("only counts credential failures and only on the password sign-in path", async () => {
    const { store, counts } = memoryStore();
    const body = { email: "ada@example.com" };
    await trackLoginOutcome(
      { path: "/sign-in/email", body, returned: new APIError("TOO_MANY_REQUESTS", { message: "x" }) },
      store,
    );
    await trackLoginOutcome({ path: "/sign-in/magic-link", body, returned: wrongPassword }, store);
    expect(counts.size).toBe(0);
  });
});
