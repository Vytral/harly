import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

import { applications, candidates, db, talentConsents } from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";
import { addSuppression } from "@/lib/email/suppression";
import type { WorkspaceSearchActor } from "@/features/search/scope";

import { prepareBulkEmail } from "./bulk-email";

vi.mock("server-only", () => ({}));

const ALL_ACCESS: WorkspaceSearchActor["scope"] = { jobAccess: "all", departments: [], regions: [] };

// Real SQL for who a bulk email reaches and how it reads for each of them.

describe.skipIf(!runPipelineIntegration)("bulk email preparation", () => {
  let fx: PipelineFixture;
  let actor: WorkspaceSearchActor;

  beforeAll(async () => {
    fx = await createPipelineFixture();
    actor = { workspaceId: fx.workspaceId, userId: fx.userId, permissions: [], scope: ALL_ACCESS };
  });
  afterAll(async () => {
    await fx?.cleanup();
  });

  async function candidateWithApplication(firstName: string, email: string) {
    const { candidateId } = await fx.addApplication({ stageId: fx.stages.applied!.id });
    await db.update(candidates).set({ firstName, lastName: "Tester", email }).where(eq(candidates.id, candidateId));
    return candidateId;
  }

  it("fills the variables per candidate and escapes anything a candidate controls", async () => {
    const ava = await candidateWithApplication("Ava", "ava-bulk@example.test");
    const evil = await candidateWithApplication("<b>Eve</b>", "eve-bulk@example.test");

    const prepared = await prepareBulkEmail({
      workspaceId: fx.workspaceId,
      actor,
      candidateIds: [ava, evil],
      subject: "{{candidate_first_name}}, an update on {{job_title}}",
      body: "Hi {{candidate_first_name}},\n\nFrom {{sender_name}} at {{company_name}}.",
      companyName: "Acme",
      senderName: "Rae Recruiter",
    });

    expect(prepared.skipped).toEqual({ sample: 0, suppressed: 0, consentEnded: 0, missingValue: 0 });
    const forAva = prepared.recipients.find((r) => r.candidateId === ava)!;
    expect(forAva.subject).toMatch(/^Ava, an update on Fixture job/);
    expect(forAva.bodyText).toContain("From Rae Recruiter at Acme.");
    expect(forAva.applicationId).not.toBeNull();
    const forEve = prepared.recipients.find((r) => r.candidateId === evil)!;
    expect(forEve.bodyHtml).not.toContain("<b>Eve</b>");
    expect(forEve.bodyHtml).toContain("Hi");
  });

  it("skips people whose consent ended, unless an application of theirs is active", async () => {
    const hour = 3_600_000;
    const ids: Record<string, string> = {};
    for (const [name, kind, status] of [
      ["expired", "granted", "rejected"],
      ["withdrawn", "withdrawn", "rejected"],
      ["live", "live", "rejected"],
      ["active", "withdrawn", "active"],
      ["neverasked", null, "rejected"],
    ] as const) {
      const id = await candidateWithApplication(name, `${name}-consent@example.test`);
      ids[name] = id;
      await db.update(applications).set({ status }).where(eq(applications.candidateId, id));
      if (!kind) continue;
      await db.insert(talentConsents).values({
        workspaceId: fx.workspaceId,
        candidateId: id,
        grantedAt: new Date(Date.now() - 2 * hour),
        expiresAt: new Date(Date.now() + (kind === "granted" ? -hour : hour)),
        withdrawnAt: kind === "withdrawn" ? new Date() : null,
        source: "portal",
        purpose: "talent_pool",
        textVersion: "1",
        textHash: "hash",
        locale: "en",
      });
    }
    const prepared = await prepareBulkEmail({
      workspaceId: fx.workspaceId,
      actor,
      candidateIds: Object.values(ids),
      subject: "Hello",
      body: "A new role",
      companyName: "Acme",
      senderName: "Rae",
    });
    expect(prepared.skippedIds.consentEnded.sort()).toEqual([ids.expired, ids.withdrawn].sort());
    expect(prepared.recipients.map((row) => row.candidateId).sort()).toEqual([ids.live, ids.active, ids.neverasked].sort());
  });

  it("skips sample data, suppressed addresses and candidates a variable cannot be filled for", async () => {
    const sample = await candidateWithApplication("Sam", "sam@careers.example");
    const bounced = await candidateWithApplication("Bo", "bo-bulk@example.test");
    await addSuppression({ workspaceId: fx.workspaceId, email: "bo-bulk@example.test", reason: "bounce" });
    const optedOut = await candidateWithApplication("Oz", "oz-bulk@example.test");
    await addSuppression({ workspaceId: fx.workspaceId, email: "oz-bulk@example.test", reason: "unsubscribe" });
    const [noJob] = await db
      .insert(candidates)
      .values({ workspaceId: fx.workspaceId, firstName: "Nina", lastName: "Nojob", email: "nina-bulk@example.test" })
      .returning({ id: candidates.id });

    const prepared = await prepareBulkEmail({
      workspaceId: fx.workspaceId,
      actor,
      candidateIds: [sample, bounced, optedOut, noJob!.id],
      subject: "About {{job_title}}",
      body: "Hello",
      companyName: "Acme",
      senderName: "Rae",
    });

    expect(prepared.recipients).toHaveLength(0);
    expect(prepared.skipped).toEqual({ sample: 1, suppressed: 2, consentEnded: 0, missingValue: 1 });
  });

  it("never reaches a candidate of another workspace", async () => {
    const other = await createPipelineFixture();
    try {
      const { candidateId } = await other.addApplication({ stageId: other.stages.applied!.id });
      const prepared = await prepareBulkEmail({
        workspaceId: fx.workspaceId,
        actor,
        candidateIds: [candidateId],
        subject: "Hi",
        body: "Hello",
        companyName: "Acme",
        senderName: "Rae",
      });
      expect(prepared.recipients).toHaveLength(0);
      expect(prepared.unavailable).toBe(1);
    } finally {
      await other.cleanup();
    }
  });
});
