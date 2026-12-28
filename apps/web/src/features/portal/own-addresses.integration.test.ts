import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { db, workspaceSettings } from "@harly/db";

import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";

import { teamAddresses } from "./own-addresses";

vi.mock("server-only", () => ({}));

describe.skipIf(!runPipelineIntegration)("whose address it is (database)", () => {
  let fx: PipelineFixture;
  beforeAll(async () => {
    fx = await createPipelineFixture();
    await db.insert(workspaceSettings).values({ organizationId: fx.workspaceId }).onConflictDoNothing();
  });
  afterAll(async () => {
    await fx?.cleanup();
  });
  async function isTeams(sender: string, address: string) {
    await db.update(workspaceSettings).set({ emailFrom: sender }).where(eq(workspaceSettings.organizationId, fx.workspaceId));
    return (await teamAddresses(fx.workspaceId, [address]))(address);
  }

  it.each([
    "yahoo.es", "yahoo.co.uk", "yahoo.com.br", "hotmail.es", "outlook.es", "live.nl", "libero.it", "free.fr",
    "t-online.de", "gmx.net", "pm.me", "qq.com", "mail.ru", "uol.com.br", "gmail.com", "ziggo.nl",
  ])("a candidate at %s is not the team because it also sends from there", async (domain) => {
    expect(await isTeams(`Jobs <jobs@${domain}>`, `someone@${domain}`)).toBe(false);
    expect(await isTeams(`Jobs <jobs@${domain}>`, `jobs+tag@${domain}`)).toBe(true);
  });

  it.each([
    ["jobs@acme-hiring.test", "ana@acme-hiring.test", true],
    ["jobs@mail.acme-hiring.test", "ana@acme-hiring.test", true],
    ["jobs@acme-hiring.test", "ana@eu.acme-hiring.test", true],
    ["jobs@acme-hiring.test", "ana@notacme-hiring.test", false],
    ["jobs@bücher-hiring.test", "ana@xn--bcher-hiring-dlb.test", true],
    ["jobs@acme-hiring.test", "ana@outside.test", false],
    // Companies whose name is also a mail provider's.
    ["jobs@live.tv", "ana@live.tv", true],
    ["jobs@web.ai", "ana@web.ai", true],
    ["jobs@mail.io", "ana@mail.io", true],
    ["jobs@terra.bio", "ana@terra.bio", true],
  ])("sender %s, address %s", async (sender, address, expected) => {
    expect(await isTeams(sender, address)).toBe(expected);
  });
});
