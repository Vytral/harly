import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { apiContracts } from "./registry";
import { testApiAccess } from "@/test-support/api-access";

const mocks = vi.hoisted(() => ({
  authenticate: vi.fn(),
  canAccess: vi.fn(),
}));

vi.mock("@/server/api/auth", () => ({
  requireOperation: vi.fn(),
  authenticateApiKey: mocks.authenticate,
  requireScope: vi.fn(),
}));
vi.mock("@/server/api/idempotency", () => ({
  reserveIdempotencyKey: vi.fn(async () => ({ kind: "not_requested" })),
  releaseIdempotencyReservation: vi.fn(async () => undefined),
}));
vi.mock("@/features/workspaces/actor-access", () => ({
  actorCanAccess: mocks.canAccess,
}));

import { buildRouteHandler, defineContract } from "./core";

const ID = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

function request(method: string, body?: unknown) {
  return new Request("https://example.test/api/v1/x", {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

describe("every v1 contract declares how it relates to role scope", () => {
  it("has an access declaration", () => {
    for (const contract of apiContracts) {
      expect(contract.access, contract.operationId).toBeDefined();
    }
  });

  it("checks the record named in the path of every by-id operation", () => {
    for (const contract of apiContracts) {
      const pathParams = contract.path.match(/\{(\w+)\}/g) ?? [];
      if (!pathParams.length || contract.access.records === "none") continue;
      if (contract.access.records === "unrestricted-only") continue;
      expect(
        contract.access.refs?.some((ref) => ref.from === "path" && ref.field === "id"),
        `${contract.operationId} must check its {id} against the creator's role scope`,
      ).toBe(true);
    }
  });

  it("checks every id a request body names", () => {
    for (const contract of apiContracts) {
      const body =
        contract.requestBody && "schema" in contract.requestBody
          ? contract.requestBody.schema
          : contract.requestBody;
      const shape = body instanceof z.ZodObject ? Object.keys(body.shape) : [];
      const recordFields: Record<string, string> = {
        jobId: "job",
        candidateId: "candidate",
        applicationId: "application",
        interviewId: "interview",
      };
      for (const field of shape) {
        const resource = recordFields[field];
        if (!resource || contract.access.records !== "scoped") continue;
        // The bulk operation judges each candidate itself so one hidden id
        // does not fail the whole batch.
        if (field === "candidateIds") continue;
        expect(
          contract.access.refs?.some(
            (ref) => ref.from === "body" && ref.field === field && ref.resource === resource,
          ),
          `${contract.operationId} body field ${field}`,
        ).toBe(true);
      }
    }
  });
});

describe("buildRouteHandler enforces the creator's role scope", () => {
  const contract = defineContract({
    method: "POST",
    path: "/api/v1/x/{id}",
    operationId: "scopedOp",
    summary: "test",
    auth: { scopes: ["jobs:read"] },
    access: {
      records: "scoped",
      refs: [
        { from: "path", field: "id", resource: "application" },
        { from: "body", field: "candidateId", resource: "candidate" },
      ],
    },
    parameters: { path: z.object({ id: z.string() }) },
    requestBody: z.object({ candidateId: z.string().nullable() }),
    responses: { 200: z.object({}) },
  });
  const handler = vi.fn(async () => Response.json({ ok: true }));
  const route = buildRouteHandler(contract, handler);
  const call = (body: unknown) =>
    route(request("POST", body), { params: Promise.resolve({ id: ID }) });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authenticate.mockResolvedValue({
      workspaceId: "ws-1",
      type: "secret",
      scopes: ["jobs:read"],
      access: testApiAccess(),
    });
    mocks.canAccess.mockResolvedValue(true);
  });

  it("runs the handler when every named record is visible", async () => {
    const response = await call({ candidateId: OTHER });
    expect(response.status).toBe(200);
    expect(mocks.canAccess).toHaveBeenCalledWith(expect.anything(), "application", ID);
    expect(mocks.canAccess).toHaveBeenCalledWith(expect.anything(), "candidate", OTHER);
  });

  it("answers 404, not 403, for a path record outside the scope", async () => {
    mocks.canAccess.mockImplementation(async (_actor, resource) => resource !== "application");
    await expect(call({ candidateId: null })).rejects.toMatchObject({
      status: 404,
      message: "Application not found.",
    });
    expect(handler).not.toHaveBeenCalled();
  });

  it("answers 404 for a body record outside the scope", async () => {
    mocks.canAccess.mockImplementation(async (_actor, resource) => resource !== "candidate");
    await expect(call({ candidateId: OTHER })).rejects.toMatchObject({
      status: 404,
      message: "Candidate not found.",
    });
    expect(handler).not.toHaveBeenCalled();
  });

  it("skips a null reference", async () => {
    await call({ candidateId: null });
    expect(mocks.canAccess).toHaveBeenCalledTimes(1);
  });

  it("refuses a workspace-wide operation to a role limited to assigned jobs", async () => {
    const wide = buildRouteHandler(
      defineContract({
        method: "GET",
        path: "/api/v1/wide",
        operationId: "wide",
        summary: "test",
        auth: { scopes: ["activity:read"] },
        access: { records: "unrestricted-only" },
        responses: { 200: z.object({}) },
      }),
      handler,
    );
    mocks.authenticate.mockResolvedValue({
      workspaceId: "ws-1",
      type: "secret",
      scopes: ["activity:read"],
      access: {
        ...testApiAccess(),
        scope: { jobAccess: "assigned", departments: [], regions: [] },
      },
    });
    await expect(
      wide(new Request("https://example.test/api/v1/wide")),
    ).rejects.toMatchObject({ status: 403 });
    expect(handler).not.toHaveBeenCalled();
  });
});
