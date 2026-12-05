import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

import { candidateDemographics, candidates, db, organization } from "@harly/db";

vi.mock("server-only", () => ({}));

import { deleteSelfIdentification, recordSelfIdentification } from "./self-id-store";

const integration = process.env.RUN_CANDIDATE_DELETION_INTEGRATION === "1" ? describe : describe.skip;

integration("voluntary self-identification storage", () => {
  const workspaceId = `self-id-it-${randomUUID()}`;
  let candidateId: string;

  beforeAll(async () => {
    await db.insert(organization).values({ id: workspaceId, name: "Self-ID integration", slug: workspaceId, createdAt: new Date() });
    [{ id: candidateId }] = await db
      .insert(candidates)
      .values({ workspaceId, firstName: "Sam", lastName: "Sample", email: `sam-${randomUUID()}@careers.example` })
      .returning({ id: candidates.id });
  });

  afterAll(async () => {
    await db.delete(organization).where(eq(organization.id, workspaceId));
  });

  it("keeps answers only in candidate_demographics and replaces them on a later submission", async () => {
    const answers = { gender: "female", ethnicity: "declined", disability: null, veteranStatus: null };
    await recordSelfIdentification({ workspaceId, candidateId, demographics: answers });
    await recordSelfIdentification({ workspaceId, candidateId, demographics: { ...answers, gender: "male" } });

    const rows = await db.select().from(candidateDemographics).where(eq(candidateDemographics.candidateId, candidateId));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ gender: "male", ethnicity: "declined", disability: null, source: "self_reported" });

    // Nothing about it lands on the candidate row.
    const [candidate] = await db.select().from(candidates).where(eq(candidates.id, candidateId));
    expect(JSON.stringify(candidate)).not.toContain("declined");
  });

  it("deletes the answers on request", async () => {
    await deleteSelfIdentification({ workspaceId, candidateId });
    expect(await db.select().from(candidateDemographics).where(eq(candidateDemographics.candidateId, candidateId))).toHaveLength(0);
  });
});
