import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import * as t from "@harly/db";
import { db } from "@harly/db";

import { addMember } from "@/test-support/member-fixture";
import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";

vi.mock("server-only", () => ({}));

import { hiddenNotices } from "./access";

describe.skipIf(!runPipelineIntegration)("notices about an offer letter (database)", () => {
  let fx: PipelineFixture;
  let admin: string;

  beforeAll(async () => {
    fx = await createPipelineFixture();
    admin = await addMember(fx.workspaceId, "admin", "admin");
  });
  afterAll(async () => fx?.cleanup());

  it("judges a letter's notice by the offer's candidate", async () => {
    const hidden = async (anonymized: boolean) => {
      const { candidateId, applicationId } = await fx.addApplication({ stageId: fx.stages.offer!.id });
      if (anonymized) {
        const { eq } = await import("drizzle-orm");
        await db.update(t.candidates).set({ anonymizedAt: new Date() }).where(eq(t.candidates.id, candidateId));
      }
      const [offer] = await db
        .insert(t.offers)
        .values({ workspaceId: fx.workspaceId, applicationId, candidateId, jobId: fx.jobId, title: "Engineer", createdById: fx.userId })
        .returning();
      const [document] = await db
        .insert(t.documents)
        .values({ workspaceId: fx.workspaceId, name: "Offer.pdf", originalName: "Offer.pdf", mimeType: "application/pdf", sizeBytes: 1, checksum: "c", storageKey: randomUUID() })
        .returning();
      await db.insert(t.documentAssociations).values({ workspaceId: fx.workspaceId, documentId: document!.id, targetType: "offer_letter", targetId: offer!.id });
      const notice = { id: randomUUID(), type: "document.expired", href: `/dashboard/documents/${document!.id}`, metadata: {}, dedupeKey: null };
      return (await hiddenNotices({ workspaceId: fx.workspaceId, userId: admin, role: "admin" }, [notice])).has(notice.id);
    };

    expect(await hidden(false)).toBe(false);
    expect(await hidden(true)).toBe(true);
  });
});
