import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticate: vi.fn(),
  moveApplicationStageForApi: vi.fn(),
  rejectApplicationForApi: vi.fn(),
  hireApplicationForApi: vi.fn(),
  actor: { userId: "creator-1", authorize: vi.fn() },
}));

vi.mock("@/server/api/auth", () => ({
  requireOperation: vi.fn(),
  authenticateApiKey: mocks.authenticate,
  hasApiScope: (scopes: string[], scope: string) => scopes.includes(scope),
  requireScope: vi.fn(),
  getRequestRateLimit: () => null,
}));
vi.mock("@/features/workspaces/actor-access", () => ({
  actorCanAccess: vi.fn(async () => true),
}));
vi.mock("@/server/api/idempotency", () => ({
  reserveIdempotencyKey: vi.fn(async () => ({ kind: "not_requested" })),
  releaseIdempotencyReservation: vi.fn(async () => undefined),
}));
vi.mock("@/server/observability/metrics", () => ({
  recordHttpError: vi.fn(),
  recordHttpRequest: vi.fn(),
}));
vi.mock("@/lib/logger", () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() }),
}));
vi.mock("@/features/applications/service", () => ({
  moveApplicationStageForApi: mocks.moveApplicationStageForApi,
  rejectApplicationForApi: mocks.rejectApplicationForApi,
  hireApplicationForApi: mocks.hireApplicationForApi,
  serializeApplication: (application: { id: string }) => ({ id: application.id }),
}));
vi.mock("@/features/applications/transition-actors", () => ({
  apiKeyTransitionActor: vi.fn(async () => mocks.actor),
}));

import { testApiAccess } from "@/test-support/api-access";
import { POST as rejectPost } from "./reject/route";
import { POST as movePost } from "./move/route";
import { POST as hirePost } from "./hire/route";

const APPLICATION_ID = "123e4567-e89b-12d3-a456-426614174000";
const STAGE_ID = "423e4567-e89b-12d3-a456-426614174000";
const TEMPLATE_ID = "523e4567-e89b-12d3-a456-426614174000";
const params = { params: Promise.resolve({ id: APPLICATION_ID }) };

function post(body?: string) {
  return new Request("https://harly.example/api/v1/applications/x", {
    method: "POST",
    headers: { authorization: "Bearer harly_sk_test", "content-type": "application/json" },
    body,
  });
}

describe("reject / move / hire routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authenticate.mockResolvedValue({
      workspaceId: "ws-1",
      keyId: "key",
      createdById: "creator-1",
      type: "secret",
      environment: "test",
      scopes: ["applications:reject", "applications:hire", "applications:write"],
      access: testApiAccess(),
      rateLimit: { limit: 1000, remaining: 999, resetAt: 0 },
    });
    for (const fn of [mocks.moveApplicationStageForApi, mocks.rejectApplicationForApi, mocks.hireApplicationForApi]) {
      fn.mockResolvedValue({ id: APPLICATION_ID });
    }
  });

  it("rejects without a body exactly as before: no decision fields are sent", async () => {
    const response = await rejectPost(post(), params);
    expect(response.status).toBe(200);
    expect(mocks.rejectApplicationForApi).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      applicationId: APPLICATION_ID,
      rejection: {},
      actor: mocks.actor,
    });
  });

  it("passes the optional reason, note, email choice and template through", async () => {
    const body = { reasonCode: "skills_mismatch", note: "Close call", sendEmail: false, templateId: TEMPLATE_ID };
    const response = await rejectPost(post(JSON.stringify(body)), params);
    expect(response.status).toBe(200);
    expect(mocks.rejectApplicationForApi).toHaveBeenCalledWith(
      expect.objectContaining({ rejection: body }),
    );
  });

  it("refuses a malformed or invalid body instead of silently using the defaults", async () => {
    for (const body of ["{not json", JSON.stringify({ sendEmail: "yes" }), JSON.stringify({ templateId: "nope" })]) {
      const response = await rejectPost(post(body), params);
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(response.status).toBeLessThan(500);
    }
    expect(mocks.rejectApplicationForApi).not.toHaveBeenCalled();
  });

  it("lets a stage move carry the rejection decision and acts as the key's actor", async () => {
    await movePost(
      post(JSON.stringify({ toStageId: STAGE_ID, rejection: { reasonCode: "position_filled" } })),
      params,
    );
    expect(mocks.moveApplicationStageForApi).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      applicationId: APPLICATION_ID,
      toStageId: STAGE_ID,
      rejection: { reasonCode: "position_filled" },
      actor: mocks.actor,
    });
  });

  it("hires as the key's actor", async () => {
    await hirePost(post(), params);
    expect(mocks.hireApplicationForApi).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      applicationId: APPLICATION_ID,
      actor: mocks.actor,
    });
  });
});
