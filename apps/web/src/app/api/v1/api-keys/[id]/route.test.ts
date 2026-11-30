import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticate: vi.fn(),
  list: vi.fn(),
  revoke: vi.fn(),
  getRequestRateLimit: vi.fn(() => null),
}));

vi.mock("@/features/developers/data", () => ({
  listApiKeys: mocks.list,
  revokeApiKey: mocks.revoke,
}));
vi.mock("@/server/api/auth", () => ({
  authenticateApiKey: mocks.authenticate,
  hasApiScope: (scopes: string[], scope: string) => scopes.includes(scope),
  getRequestRateLimit: mocks.getRequestRateLimit,
}));

import { DELETE } from "./route";

const BROAD = "11111111-1111-4111-8111-111111111111";
const NARROW = "22222222-2222-4222-8222-222222222222";
const MISSING = "33333333-3333-4333-8333-333333333333";

function call(id: string) {
  return DELETE(
    new Request(`https://example.test/api/v1/api-keys/${id}`, { method: "DELETE" }),
    { params: Promise.resolve({ id }) } as never,
  );
}

describe("DELETE /api/v1/api-keys/[id]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authenticate.mockResolvedValue({
      workspaceId: "ws-1",
      keyId: "caller-key",
      type: "secret",
      environment: "live",
      scopes: ["api_keys:write", "jobs:read"],
    });
  });

  it("refuses to revoke a key with broader scopes than the caller", async () => {
    mocks.list.mockResolvedValue([
      { id: BROAD, scopes: ["api_keys:write", "jobs:read", "candidates:write"] },
    ]);
    const response = await call(BROAD);
    expect(response.status).toBe(403);
    expect(mocks.revoke).not.toHaveBeenCalled();
  });

  it("revokes a key whose scopes the caller fully holds", async () => {
    mocks.list.mockResolvedValue([{ id: NARROW, scopes: ["jobs:read"] }]);
    const response = await call(NARROW);
    expect(response.status).toBe(200);
    expect(mocks.revoke).toHaveBeenCalledWith(
      expect.objectContaining({ keyId: NARROW, workspaceId: "ws-1" }),
    );
  });

  it("returns 404 for an unknown key", async () => {
    mocks.list.mockResolvedValue([]);
    const response = await call(MISSING);
    expect(response.status).toBe(404);
    expect(mocks.revoke).not.toHaveBeenCalled();
  });
});
