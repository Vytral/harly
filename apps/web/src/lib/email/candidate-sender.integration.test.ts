import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { db, workspaceSettings } from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

const mail = vi.hoisted(() => ({
  config: { provider: "resend", apiKey: "test", from: "Acme <hiring@acme.example>" },
  create: vi.fn(),
  override: vi.fn(async (_ws: string, _actor: unknown, config: { from: string }) => ({
    ...config,
    from: "Ana <ana@acme.example>",
  })),
}));
vi.mock("./config", () => ({ getWorkspaceEmailConfig: async () => mail.config }));
vi.mock("./sender-identity", () => ({ resolveSenderFromOverride: mail.override }));
vi.mock("@harly/emails", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@harly/emails")>()),
  createEmailSender: mail.create,
}));

import { getWorkspaceEmailSender } from "./index";

describe.skipIf(!runPipelineIntegration)("candidate sender mode (database)", () => {
  let fx: PipelineFixture;

  beforeAll(async () => {
    fx = await createPipelineFixture();
  });
  afterAll(async () => {
    await fx?.cleanup();
  });

  async function from(
    settings: { candidateSenderMode: "member" | "workspace" | null; candidateSenderName?: string | null },
    automated?: { locale?: string },
  ) {
    await db
      .insert(workspaceSettings)
      .values({ organizationId: fx.workspaceId, ...settings })
      .onConflictDoUpdate({
        target: workspaceSettings.organizationId,
        set: { candidateSenderName: null, ...settings },
      });
    mail.create.mockClear();
    await getWorkspaceEmailSender(fx.workspaceId, fx.userId, automated);
    return mail.create.mock.calls[0]![0].from as string;
  }

  it("keeps the person as sender until the workspace chooses the team", async () => {
    for (const candidateSenderMode of [null, "member"] as const) {
      expect(await from({ candidateSenderMode }, {})).toBe("Ana <ana@acme.example>");
    }
  });

  it("sends automated candidate mail from the workspace address under the chosen name", async () => {
    const chosen = await from(
      { candidateSenderMode: "workspace", candidateSenderName: "People team" },
      { locale: "es" },
    );
    expect(chosen).toContain("People team");
    expect(chosen).toContain("<hiring@acme.example>");
    expect(await from({ candidateSenderMode: "workspace" }, { locale: "es" })).toContain("Equipo");
  });

  it("leaves mail a person wrote alone", async () => {
    expect(await from({ candidateSenderMode: "workspace" })).toBe("Ana <ana@acme.example>");
  });
});
