import { beforeEach, describe, expect, it, vi } from "vitest";

// authorizeUserCreation issues its lookups in a fixed order:
// bootstrap -> invitation proof (only with an id) -> pending invitation by
// email (only for provider-verified emails) -> invite link token.
const queue = vi.hoisted(() => ({ results: [] as unknown[][], calls: 0 }));

vi.mock("@harly/db", () => {
  const table = new Proxy({}, { get: (_t, p) => String(p) });
  const chain = (): unknown =>
    new Proxy(function () {}, {
      get: (_t, prop) =>
        prop === "then"
          ? (resolve: (v: unknown) => unknown) => {
              queue.calls += 1;
              return resolve(queue.results.shift() ?? []);
            }
          : () => chain(),
    });
  return {
    db: { select: () => chain() },
    deploymentBootstrap: table,
    invitation: table,
    member: table,
    organization: table,
    user: table,
    workspaceSettings: table,
  };
});

import { authorizeUserCreation } from "./setup";

beforeEach(() => {
  queue.results = [];
  queue.calls = 0;
});

describe("authorizeUserCreation with invitations", () => {
  it("rejects sign-up that only knows the invitee's email", async () => {
    // bootstrap completed; no invitation id supplied; email not provider-verified.
    queue.results = [[{ completedAt: new Date() }], []];
    await expect(
      authorizeUserCreation({ email: "invitee@example.test", emailVerified: false }),
    ).rejects.toThrow(/invite-only/i);
  });

  it("rejects a wrong or mismatched invitation id", async () => {
    queue.results = [[{ completedAt: new Date() }], [], []];
    await expect(
      authorizeUserCreation({
        email: "invitee@example.test",
        invitationId: "not-the-invitation",
      }),
    ).rejects.toThrow(/invite-only/i);
  });

  it("allows sign-up with the emailed invitation id and reports it as proof", async () => {
    queue.results = [[{ completedAt: new Date() }], [{ id: "inv-1" }]];
    await expect(
      authorizeUserCreation({ email: "Invitee@Example.test", invitationId: "inv-1" }),
    ).resolves.toEqual({ verifiedByInvitation: true });
  });

  it("allows a provider-verified email (OAuth/SSO/magic link) with a pending invitation", async () => {
    // bootstrap, then the by-email pending invitation lookup.
    queue.results = [[{ completedAt: new Date() }], [{ id: "inv-1" }]];
    await expect(
      authorizeUserCreation({ email: "invitee@example.test", emailVerified: true }),
    ).resolves.toBeUndefined();
  });

  it("never trusts the by-email invitation when the provider did not verify the address", async () => {
    // Even if a pending invitation exists for the email it must not be consulted.
    queue.results = [[{ completedAt: new Date() }], [{ id: "inv-1" }], []];
    await expect(
      authorizeUserCreation({ email: "invitee@example.test", emailVerified: false }),
    ).rejects.toThrow(/invite-only/i);
  });
});
