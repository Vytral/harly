import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { db, integrationHealth, organization } from "@harly/db";

import { getIntegrationAttention } from "@/features/integrations/health/repository";
import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

vi.mock("server-only", () => ({}));

import { aiHealthMiddleware } from "./health";

describe.skipIf(!runPipelineIntegration)("recurring AI failures (database)", () => {
  const workspaceId = `ai-health-${randomUUID().slice(0, 8)}`;
  const call = (doGenerate: () => Promise<unknown>) =>
    aiHealthMiddleware(workspaceId).wrapGenerate!({ doGenerate } as never);
  const failing = (statusCode: number) => () => Promise.reject(Object.assign(new Error("secret prompt text"), { statusCode }));
  const attempt = async (statusCode: number) => call(failing(statusCode)).then(() => undefined, () => undefined);
  const row = async () => (await db.select().from(integrationHealth).where(eq(integrationHealth.workspaceId, workspaceId)))[0];

  beforeAll(async () => {
    await db.insert(organization).values({ id: workspaceId, name: "AI", slug: workspaceId, createdAt: new Date() });
  });
  afterAll(async () => {
    await db.delete(organization).where(eq(organization.id, workspaceId));
  });

  it("keeps one notice however often and at once it fails, and clears it when it works again", { timeout: 30_000 }, async () => {
    // One passing hiccup is not announced.
    await attempt(503);
    await vi.waitFor(async () => expect((await row())?.consecutiveFailures).toBe(1));
    expect(await getIntegrationAttention(workspaceId)).toEqual([]);

    await Promise.all(Array.from({ length: 30 }, () => attempt(503)));
    await vi.waitFor(async () => expect((await row())?.consecutiveFailures).toBe(31), { timeout: 15_000 });
    const notices = await getIntegrationAttention(workspaceId);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ integration: "ai", state: "degraded", lastError: "The AI provider answered HTTP 503" });

    // A refused key is the same notice, more severe.
    await attempt(401);
    await vi.waitFor(async () => expect((await row())?.state).toBe("needs_reconnect"));
    expect(await getIntegrationAttention(workspaceId)).toHaveLength(1);

    await new Promise((resolve) => setTimeout(resolve, 5));
    await call(async () => "ok");
    await vi.waitFor(async () => expect((await row())?.state).toBe("connected"));
    expect(await getIntegrationAttention(workspaceId)).toEqual([]);
  });
});
