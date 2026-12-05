import { beforeEach, describe, expect, it, vi } from "vitest";

const { safeFetchWebhook } = vi.hoisted(() => ({ safeFetchWebhook: vi.fn() }));
vi.mock("@/lib/ssrf", () => ({ safeFetchWebhook }));
vi.mock("@/server/notify/inbox", () => ({ createNotification: vi.fn() }));
vi.mock("@/lib/email/outbox-processor", () => ({ enqueueEmailOutbox: vi.fn() }));
vi.mock("@/lib/cal/config", () => ({ getWorkspaceCalStatus: vi.fn() }));
vi.mock("@/features/candidates/deletion-jobs", () => ({ queueCandidateErasureForWorkflow: vi.fn() }));
vi.mock("@/lib/crypto", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  decryptSecret: vi.fn((s: { ciphertext: string }) => `plain-${s.ciphertext}`),
}));

import { ACTION_REGISTRY, type ActionContext } from "./registry";

function queuedDatabase(rows: unknown[][]) {
  return {
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn(() => ({
          limit: vi.fn().mockImplementation(async () => rows.shift() ?? []),
        })),
      })),
    })),
  } as never;
}

function ctxFor(rows: unknown[][]): ActionContext {
  return {
    database: queuedDatabase(rows),
    workspaceId: "workspace-1",
    actorUserId: "actor-1",
    triggerEvent: "application.created",
    triggerPayload: {},
    target: { applicationId: null, candidateId: "cand-1", jobId: null, interviewId: null, offerId: null },
    effectKey: "workflow:http-secrets",
    runId: "run-http-secrets",
    signal: new AbortController().signal,
  };
}

const secretRow = (name: string) => ({ name, ciphertext: name, iv: "iv", tag: "tag" });

describe("http_request secret expansion", () => {
  beforeEach(() => {
    safeFetchWebhook.mockReset();
    safeFetchWebhook.mockResolvedValue(new Response("ok", { status: 200 }));
  });

  it("does not expand secret placeholders that come from candidate-controlled values", async () => {
    // rows: candidate, organization, actor, then the secrets lookup.
    const ctx = ctxFor([
      [{ email: "c@example.test", firstName: "{{secrets.API_TOKEN}}", lastName: "Doe" }],
      [{ name: "Acme" }],
      [{ name: "Actor" }],
      [secretRow("API_TOKEN")],
    ]);
    const result = await ACTION_REGISTRY.http_request!.run(
      {
        url: "https://example.com/hook",
        method: "POST",
        headers: { "X-Name": "{{candidate_first_name}}" },
        body: "name={{candidate_full_name}}",
      },
      ctx,
    );

    expect(result.success).toBe(true);
    const init = safeFetchWebhook.mock.calls[0]![1] as { headers: Headers; body: string };
    expect(init.headers.get("X-Name")).toBe("{{secrets.API_TOKEN}}");
    expect(init.body).toBe("name={{secrets.API_TOKEN}} Doe");
    expect(JSON.stringify([...init.headers])).not.toContain("plain-API_TOKEN");
    expect(init.body).not.toContain("plain-API_TOKEN");
  });

  it("still expands secrets written by the author, alongside candidate values", async () => {
    const ctx = ctxFor([
      [{ email: "c@example.test", firstName: "{{secrets.API_TOKEN}}", lastName: "Doe" }],
      [{ name: "Acme" }],
      [{ name: "Actor" }],
      [secretRow("API_TOKEN")],
      [secretRow("API_TOKEN")],
    ]);
    const result = await ACTION_REGISTRY.http_request!.run(
      {
        url: "https://example.com/hook",
        method: "POST",
        headers: { Authorization: "Bearer {{secrets.API_TOKEN}}" },
        body: "{{candidate_first_name}}|{{ secrets.API_TOKEN }}",
        secretRefs: ["API_TOKEN"],
      },
      ctx,
    );

    expect(result.success).toBe(true);
    const init = safeFetchWebhook.mock.calls[0]![1] as { headers: Headers; body: string };
    expect(init.headers.get("Authorization")).toBe("Bearer plain-API_TOKEN");
    expect(init.body).toBe("{{secrets.API_TOKEN}}|plain-API_TOKEN");
  });
});
