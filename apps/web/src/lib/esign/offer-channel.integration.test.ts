import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { db, workspaceSettings } from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

vi.mock("server-only", () => ({}));

import { getWorkspaceEsignStatus } from "./config";

/**
 * Native signing is chosen when a workspace is created, never by the column
 * default: workspaces that predate it must keep delivering offers as before,
 * including those whose settings row is only created later.
 */
describe.skipIf(!runPipelineIntegration)("offer signature channel of existing workspaces", () => {
  let fx: PipelineFixture;
  const channel = async () => (await getWorkspaceEsignStatus(fx.workspaceId)).offerSignatureChannel;

  beforeAll(async () => {
    fx = await createPipelineFixture();
  });
  afterAll(async () => {
    await fx?.cleanup();
  });

  it("stays on email without a settings row, and when a row is created lazily", async () => {
    expect(await channel()).toBe("email");

    // What any unrelated settings screen does on first save.
    await db
      .insert(workspaceSettings)
      .values({ organizationId: fx.workspaceId, timezone: "UTC" });

    expect(await channel()).toBe("email");
  });

  it.each(["email", "esign", "native"] as const)("keeps a stored %s channel", async (stored) => {
    await db
      .update(workspaceSettings)
      .set({ offerSignatureChannel: stored })
      .where(eq(workspaceSettings.organizationId, fx.workspaceId));

    expect(await channel()).toBe(stored);
  });
});
