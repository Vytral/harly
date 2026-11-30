import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, generateApiKey, hashApiKey } from "@harly/api";

const mocks = vi.hoisted(() => ({
  selectRows: [] as Record<string, unknown>[],
  access: null as Record<string, unknown> | null,
  enforceRateLimit: vi.fn(),
  rateLimitResultFromError: vi.fn(() => null),
}));

vi.mock("@harly/db", () => ({
  db: {
    select: vi.fn(() => ({
      from: () => ({
        where: () => ({
          limit: async () => mocks.selectRows,
        }),
      }),
    })),
    update: vi.fn(() => ({ set: () => ({ where: () => Promise.resolve() }) })),
  },
  apiKeys: {},
}));
vi.mock("@/features/workspaces/actor-access", () => ({
  resolveActorAccess: vi.fn(async () => mocks.access),
}));
vi.mock("@/server/api/ratelimit", () => ({
  enforceRateLimit: mocks.enforceRateLimit,
  rateLimitResultFromError: mocks.rateLimitResultFromError,
}));

import type { ActorAccess } from "@/features/workspaces/actor-access";
import { authenticateApiKey, requireScope as requireApiScope } from "./auth";

const recruiterAccess: ActorAccess = {
  workspaceId: "ws-1",
  userId: "user-key-creator",
  permissions: ["candidates:view", "jobs:view"],
  scope: { jobAccess: "assigned", departments: [], regions: [] },
};

beforeEach(() => {
  mocks.access = recruiterAccess;
});

function makeKey() {
  return generateApiKey({ type: "secret", environment: "test" });
}

function buildRequest(key: string) {
  return new Request("https://example.com/api", {
    headers: { authorization: `Bearer ${key}` },
  });
}

function dbRow(key: string, id: string, scopes = ["candidates:read"]) {
  return {
    id,
    workspaceId: "ws-1",
    type: "secret",
    environment: "test",
    scopes,
    revokedAt: null,
    expiresAt: null,
    createdById: "user-key-creator",
    hashedKey: hashApiKey(key),
    lastUsedAt: null,
  };
}

describe("authenticateApiKey , per-key rate limit (F2-07)", () => {
  it("enforces a budget keyed to the API key id", async () => {
    const key = makeKey();
    mocks.selectRows = [dbRow(key.raw, "key-1")];
    mocks.enforceRateLimit.mockResolvedValue({
      limit: 1000,
      remaining: 999,
      resetAt: 0,
    });

    const ctx = await authenticateApiKey(buildRequest(key.raw));

    expect(ctx.keyId).toBe("key-1");
    expect(ctx.createdById).toBe("user-key-creator");
    expect(ctx.rateLimit).toEqual({ limit: 1000, remaining: 999, resetAt: 0 });
    expect(mocks.enforceRateLimit).toHaveBeenCalledWith(
      "apikey:key-1",
      expect.objectContaining({ limit: 1000, windowMs: 10 * 60_000 }),
    );
  });

  it("rejects authentication once the key's budget is exhausted", async () => {
    const key = makeKey();
    mocks.selectRows = [dbRow(key.raw, "key-2")];
    mocks.enforceRateLimit.mockRejectedValue(
      ApiError.rateLimited(
        "Rate limit exceeded. Slow down and try again shortly.",
      ),
    );

    await expect(authenticateApiKey(buildRequest(key.raw))).rejects.toThrow(
      ApiError,
    );
  });

  it("accepts legacy webhooks:manage for split webhook scopes", async () => {
    const key = makeKey();
    mocks.selectRows = [dbRow(key.raw, "key-webhooks", ["webhooks:manage"])];
    mocks.access = { ...recruiterAccess, permissions: ["integrations:manage"] };
    mocks.enforceRateLimit.mockResolvedValue({
      limit: 1000,
      remaining: 999,
      resetAt: 0,
    });

    await expect(
      authenticateApiKey(buildRequest(key.raw), "webhooks:read"),
    ).resolves.toMatchObject({ keyId: "key-webhooks" });
  });
});

describe("authenticateApiKey creator membership", () => {
  const okLimit = { limit: 1000, remaining: 999, resetAt: 0 };

  it("rejects a key whose creator is no longer an active member", async () => {
    const key = makeKey();
    mocks.selectRows = [dbRow(key.raw, "key-left")];
    mocks.access = null;
    mocks.enforceRateLimit.mockClear();
    mocks.enforceRateLimit.mockResolvedValue(okLimit);

    await expect(authenticateApiKey(buildRequest(key.raw))).rejects.toThrow(
      "no longer an active member",
    );
    expect(mocks.enforceRateLimit).not.toHaveBeenCalled();
  });

  it("rejects a key whose creator account was deleted", async () => {
    const key = makeKey();
    mocks.selectRows = [{ ...dbRow(key.raw, "key-orphan"), createdById: null }];
    mocks.enforceRateLimit.mockResolvedValue(okLimit);

    await expect(authenticateApiKey(buildRequest(key.raw))).rejects.toThrow(
      ApiError,
    );
  });
});

describe("authenticateApiKey acts as the creator", () => {
  const okLimit = { limit: 1000, remaining: 999, resetAt: 0 };

  it("exposes the creator's current permissions and role scope", async () => {
    const key = makeKey();
    mocks.selectRows = [dbRow(key.raw, "key-scope")];
    mocks.enforceRateLimit.mockResolvedValue(okLimit);

    const ctx = await authenticateApiKey(buildRequest(key.raw));

    expect(ctx.access).toEqual(recruiterAccess);
  });

  it("refuses a scope whose permission the creator no longer holds", async () => {
    const key = makeKey();
    mocks.selectRows = [dbRow(key.raw, "key-demoted", ["candidates:write"])];
    mocks.enforceRateLimit.mockResolvedValue(okLimit);

    await expect(
      authenticateApiKey(buildRequest(key.raw), "candidates:write"),
    ).rejects.toThrow("no longer holds the `candidates:edit` permission");
  });

  it("lets a publishable key bypass the creator's role scope and permissions", async () => {
    const key = generateApiKey({ type: "publishable", environment: "test" });
    mocks.selectRows = [
      {
        ...dbRow(key.raw, "key-public", ["jobs:read"]),
        type: "publishable",
      },
    ];
    mocks.access = { ...recruiterAccess, permissions: [] };
    mocks.enforceRateLimit.mockResolvedValue(okLimit);

    const ctx = await authenticateApiKey(buildRequest(key.raw), "jobs:read");

    expect(ctx.access.scope).toEqual({
      jobAccess: "all",
      departments: [],
      regions: [],
    });
  });

  it("explains that deleting a candidate needs its own scope", async () => {
    const key = makeKey();
    mocks.selectRows = [dbRow(key.raw, "key-write", ["candidates:write"])];
    mocks.enforceRateLimit.mockResolvedValue(okLimit);

    await expect(
      authenticateApiKey(buildRequest(key.raw), "candidates:delete"),
    ).rejects.toThrow("no longer comes with `candidates:write`");
  });
});

describe("requireScope webhook legacy compatibility", () => {
  it("accepts webhooks:manage for split webhook scopes only", () => {
    const context = {
      workspaceId: "ws-1",
      keyId: "key-1",
      createdById: null,
      type: "secret" as const,
      environment: "test" as const,
      scopes: ["webhooks:manage"] as ["webhooks:manage"],
      access: {
        ...recruiterAccess,
        permissions: ["integrations:manage"] as ActorAccess["permissions"],
      },
      rateLimit: { limit: 1000, remaining: 999, resetAt: 0 },
    };

    expect(() => requireApiScope(context, "webhooks:read")).not.toThrow();
    expect(() => requireApiScope(context, "webhooks:write")).not.toThrow();
    expect(() => requireApiScope(context, "jobs:read")).toThrow(ApiError);
  });
});

describe("legacy umbrella scopes", () => {
  it("keep covering the finer scopes split out of them", async () => {
    const { hasApiScope } = await import("./auth");
    expect(hasApiScope(["jobs:write"], "jobs:publish")).toBe(true);
    expect(hasApiScope(["offers:write"], "offers:decide")).toBe(true);
    expect(hasApiScope(["applications:write"], "applications:reject")).toBe(true);
    expect(hasApiScope(["applications:write"], "applications:hire")).toBe(true);
    expect(hasApiScope(["jobs:publish"], "jobs:write")).toBe(false);
    expect(hasApiScope(["jobs:read"], "jobs:publish")).toBe(false);
  });
});
