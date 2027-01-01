import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";

import { db, organization, user, workspaceSettings } from "@harly/db";

import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

// The dataset is not under test: only the settings the workspace starts with.
vi.mock("@harly/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@harly/db")>()),
  seedDemoWorkspace: vi.fn(async () => undefined),
}));

import { createDemoSandbox } from "./sandbox";

describe.skipIf(!runPipelineIntegration)("a new demo sandbox (database)", () => {
  it("starts with the same settings as a new installation", async () => {
    const sandbox = await createDemoSandbox({ style: "minimal" as never });
    try {
      const [settings] = await db
        .select({
          channel: workspaceSettings.offerSignatureChannel,
          teamNotifications: workspaceSettings.teamNotificationDefaults,
        })
        .from(workspaceSettings)
        .where(eq(workspaceSettings.organizationId, sandbox.workspaceId));
      expect(settings).toEqual({
        channel: "native",
        teamNotifications: { new_applications: { email: "batch" } },
      });
    } finally {
      await db.delete(organization).where(eq(organization.id, sandbox.workspaceId));
      await db.delete(user).where(eq(user.id, sandbox.userId));
    }
  });

  it("leaves a settings row created later for an existing workspace without them", async () => {
    const id = `lazy-${crypto.randomUUID()}`;
    await db.insert(organization).values({ id, name: "Lazy", slug: id, createdAt: new Date() });
    try {
      const [settings] = await db
        .insert(workspaceSettings)
        .values({ organizationId: id })
        .returning({
          channel: workspaceSettings.offerSignatureChannel,
          teamNotifications: workspaceSettings.teamNotificationDefaults,
        });
      expect(settings).toEqual({ channel: "email", teamNotifications: null });
    } finally {
      await db.delete(organization).where(eq(organization.id, id));
    }
  });
});
