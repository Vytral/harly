import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  cookies: vi.fn(),
  resolvePortalSession: vi.fn(),
  set: vi.fn(),
  where: vi.fn(),
  returning: vi.fn(),
  selects: [] as unknown[][],
  insertValues: vi.fn(),
  enqueue: vi.fn(),
  process: vi.fn(),
  notifyPrivacyRequest: vi.fn(),
  persist: vi.fn(),
  webhook: vi.fn(),
  allowed: vi.fn(async () => true),
}));
vi.mock("@/lib/portal-rate-limit", () => ({ passesPortalRateLimit: mocks.allowed }));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ cookies: mocks.cookies }));
vi.mock("drizzle-orm", () => ({
  and: (...values: unknown[]) => values,
  eq: (column: unknown, value: unknown) => [column, value],
  inArray: vi.fn(),
  isNull: (column: unknown) => ["isNull", column],
}));
vi.mock("@/server/events/emit", () => ({
  persistDomainEvent: mocks.persist,
  publishPersistedDomainEvents: vi.fn(async () => undefined),
}));
vi.mock("@/server/webhooks/emit", () => ({
  emitWebhookEvent: mocks.webhook,
  webhookOptionsAfterPersist: () => ({}),
}));
vi.mock("@harly/db", () => ({
  candidates: {
    firstName: "candidate.firstName",
    lastName: "candidate.lastName",
    email: "candidate.email",
    id: "candidate.id",
    workspaceId: "candidate.workspaceId",
    deletedAt: "candidate.deletedAt",
  },
  db: {
    async transaction(work: (tx: unknown) => unknown) {
      return work(this);
    },
    select: () => {
      const chain: Record<string, unknown> = {};
      chain.from = () => chain;
      chain.where = () => chain;
      chain.for = async () => mocks.selects.shift() ?? [];
      chain.limit = async () => mocks.selects.shift() ?? [];
      return chain;
    },
    insert: () => ({
      values: (value: unknown) => {
        mocks.insertValues(value);
        return { returning: async () => [{ id: "request-1" }] };
      },
    }),
    update: () => ({
      set: (value: unknown) => {
        mocks.set(value);
        return {
          where: (value: unknown) => {
            mocks.where(value);
            return { returning: mocks.returning };
          },
        };
      },
    }),
  },
  dsarRequests: {},
}));
vi.mock("@/lib/portal-auth", () => ({
  PORTAL_SESSION_COOKIE: "portal-session",
  resolvePortalSession: mocks.resolvePortalSession,
}));
vi.mock("@/lib/logger", () => ({
  createLogger: () => ({ error: vi.fn() }),
}));
vi.mock("@/lib/email/outbox-processor", () => ({
  enqueueEmailOutbox: mocks.enqueue,
  processEmailOutbox: mocks.process,
}));
vi.mock("@/server/notify/inbox", () => ({ notifyPrivacyRequest: mocks.notifyPrivacyRequest }));

import {
  requestPortalErasureAction,
  updatePortalEmailPreferenceAction,
  updatePortalProfileAction,
} from "./profile-actions";

vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);

const SESSION = {
  candidateId: "candidate-1",
  workspaceId: "workspace-1",
  firstName: "Casey",
  lastName: "Doe",
  email: "casey@example.test",
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.cookies.mockResolvedValue({
    get: () => ({ value: "portal-token" }),
  });
  mocks.resolvePortalSession.mockResolvedValue(SESSION);
  mocks.returning.mockResolvedValue([{ id: SESSION.candidateId }]);
  mocks.selects.length = 0;
  mocks.enqueue.mockResolvedValue("outbox-1");
  mocks.process.mockResolvedValue({ processed: 1, sent: 1, failed: 0 });
});

describe("updatePortalEmailPreferenceAction", () => {
  it("saves a normalized locale only for the candidate in the portal session", async () => {
    const result = await updatePortalEmailPreferenceAction({
      preferredEmailLocale: " PT-br ",
      candidateId: "attacker-chosen-id",
    });

    expect(result).toEqual({ ok: true });
    expect(mocks.set).toHaveBeenCalledWith({
      preferredEmailLocale: "pt-BR",
      updatedAt: expect.any(Date),
    });
    expect(mocks.where).toHaveBeenCalledWith([
      ["candidate.id", SESSION.candidateId],
      ["candidate.workspaceId", SESSION.workspaceId],
      ["isNull", "candidate.deletedAt"],
    ]);
  });

  it("clears the saved locale when null is submitted", async () => {
    await expect(
      updatePortalEmailPreferenceAction({ preferredEmailLocale: null }),
    ).resolves.toEqual({ ok: true });
    expect(mocks.set).toHaveBeenCalledWith({
      preferredEmailLocale: null,
      updatedAt: expect.any(Date),
    });
  });

  it("rejects unsupported locales without writing", async () => {
    await expect(
      updatePortalEmailPreferenceAction({ preferredEmailLocale: "pt-PT" }),
    ).resolves.toMatchObject({ ok: false });
    expect(mocks.set).not.toHaveBeenCalled();
  });

  it("requires the authenticated portal session", async () => {
    mocks.cookies.mockResolvedValue({ get: () => undefined });
    await expect(
      updatePortalEmailPreferenceAction({ preferredEmailLocale: "es" }),
    ).resolves.toEqual({ ok: false, error: "Unauthorized." });
    expect(mocks.set).not.toHaveBeenCalled();
  });
});

describe("updatePortalProfileAction", () => {
  const profile = {
    firstName: "Casey",
    lastName: "Doe",
    phone: null,
    location: null,
    linkedinUrl: null,
    githubUrl: null,
    websiteUrl: null,
    headline: null,
  };

  it("announces one candidate.updated for one save", async () => {
    mocks.persist.mockResolvedValue({ eventId: "event-1", payload: { candidate: { id: SESSION.candidateId } } });
    mocks.selects.push([{ ...profile, id: SESSION.candidateId, firstName: "Before" }]);
    await expect(updatePortalProfileAction(profile as never)).resolves.toEqual({ ok: true });
    expect(mocks.webhook).toHaveBeenCalledTimes(1);
    expect(mocks.webhook).toHaveBeenCalledWith(
      SESSION.workspaceId,
      "candidate.updated",
      { candidate: { id: SESSION.candidateId } },
      { quiet: true },
    );
  });

  it("writes and announces nothing when nothing changed", async () => {
    mocks.selects.push([{ ...profile, id: SESSION.candidateId }]);
    await expect(updatePortalProfileAction(profile as never)).resolves.toEqual({ ok: true });
    expect(mocks.set).not.toHaveBeenCalled();
    expect(mocks.webhook).not.toHaveBeenCalled();
  });

  it("announces nothing when nobody was saved", async () => {
    await expect(updatePortalProfileAction(profile as never)).resolves.toMatchObject({ ok: false });
    expect(mocks.persist).not.toHaveBeenCalled();
    expect(mocks.webhook).not.toHaveBeenCalled();
  });

  it("refuses a save past the limit", async () => {
    mocks.allowed.mockResolvedValueOnce(false);
    await expect(updatePortalProfileAction(profile as never)).resolves.toMatchObject({ ok: false });
    expect(mocks.set).not.toHaveBeenCalled();
  });
});

describe("requestPortalErasureAction", () => {
  it("tells the owners and admins and acknowledges the request to the candidate", async () => {
    mocks.selects.push([], [{ firstName: "Casey", lastName: "Doe", email: "casey@example.test" }]);

    const result = await requestPortalErasureAction();

    expect(result).toEqual({ ok: true, status: "pending" });
    expect(mocks.notifyPrivacyRequest).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      candidateId: "candidate-1",
      candidateName: "Casey Doe",
      requestId: "request-1",
    });
    expect(mocks.enqueue).toHaveBeenCalledWith(
      "workspace-1",
      "privacy.request.received",
      { candidateEmail: "casey@example.test", candidateName: "Casey Doe" },
      "privacy-request:request-1",
    );
  });

  it("keeps the request when telling the team fails", async () => {
    mocks.selects.push([], [{ firstName: "Casey", lastName: "Doe", email: "casey@example.test" }]);
    mocks.notifyPrivacyRequest.mockRejectedValueOnce(new Error("db down"));

    await expect(requestPortalErasureAction()).resolves.toEqual({ ok: true, status: "pending" });
    expect(mocks.insertValues).toHaveBeenCalledTimes(1);
  });

  it("does not file or announce a second request while one is open", async () => {
    mocks.selects.push([{ status: "pending" }]);

    await expect(requestPortalErasureAction()).resolves.toEqual({ ok: true, status: "pending" });
    expect(mocks.insertValues).not.toHaveBeenCalled();
    expect(mocks.notifyPrivacyRequest).not.toHaveBeenCalled();
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });
});
