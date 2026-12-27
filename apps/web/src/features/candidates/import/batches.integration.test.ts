import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";

import { applications, candidates, db, domainEventOutbox } from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

/** A failed ATS batch against a real Postgres, then the same import again. */
const mocks = vi.hoisted(() => ({
  requireJobPermission: vi.fn(),
  fetchRows: vi.fn(),
}));

vi.mock("@/features/workspaces/permissions-server", () => ({
  requireJobPermission: mocks.requireJobPermission,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/server/webhooks/emit", () => ({ emitWebhookEvent: vi.fn(async () => undefined) }));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
vi.mock("./lever", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./lever")>()),
  fetchLeverCandidateImportRows: mocks.fetchRows,
}));

import { importLeverCandidatesAction } from "./actions";

describe.skipIf(!runPipelineIntegration)("ATS import batches (database)", () => {
  let fx: PipelineFixture;

  beforeAll(async () => {
    fx = await createPipelineFixture();
  });
  afterAll(async () => {
    await fx?.cleanup();
  });

  it("reports what a failed second batch left behind and a rerun adds no duplicates", async () => {
    const tag = randomUUID().slice(0, 8);
    const rows = Array.from({ length: 501 }, (_, index) => ({
      rowNumber: index + 2,
      values: {
        firstName: "Ada",
        lastName: `Row ${index}`,
        email: `row-${index}-${tag}@example.test`,
        phone: "",
        location: "",
        linkedinUrl: "",
        githubUrl: "",
        websiteUrl: "",
        headline: "",
      },
    }));
    mocks.fetchRows.mockResolvedValue({ rows, skipped: 0 });
    const allowed = { organization: { id: fx.workspaceId }, user: { id: fx.userId } };
    mocks.requireJobPermission.mockResolvedValue(allowed);
    // The action checks once, then every batch checks again: refuse batch two.
    mocks.requireJobPermission
      .mockResolvedValueOnce(allowed)
      .mockResolvedValueOnce(allowed)
      .mockRejectedValueOnce(new Error("forbidden"));
    const run = () => importLeverCandidatesAction({ jobId: fx.jobId, apiKey: "test-key" });
    const counts = async () => ({
      candidates: (await db.select({ id: candidates.id }).from(candidates).where(eq(candidates.workspaceId, fx.workspaceId))).length,
      applications: (await db.select({ id: applications.id }).from(applications).where(eq(applications.workspaceId, fx.workspaceId))).length,
    });

    await expect(run()).resolves.toMatchObject({
      success: false,
      partial: { imported: 500, alreadyInPipeline: 0, errors: [], notProcessed: 1 },
    });
    expect(await counts()).toEqual({ candidates: 500, applications: 500 });

    await expect(run()).resolves.toMatchObject({
      success: true,
      imported: 1,
      alreadyInPipeline: 500,
      errors: [],
    });
    expect(await counts()).toEqual({ candidates: 501, applications: 501 });
    // An import is silent: nothing for tag, note or owner automations.
    expect(
      await db
        .select({ name: domainEventOutbox.eventName })
        .from(domainEventOutbox)
        .where(
          and(
            eq(domainEventOutbox.workspaceId, fx.workspaceId),
            inArray(domainEventOutbox.eventName, ["candidate.tag_added", "candidate.note_added", "application.owner_changed"]),
          ),
        ),
    ).toEqual([]);
  }, 120_000);
});
