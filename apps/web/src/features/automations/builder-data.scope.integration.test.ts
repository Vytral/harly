import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

import { customRoles, db, interviews } from "@harly/db";

import {
  createAuthorizationFixture,
  type ActorKey,
  type AuthorizationFixture,
} from "@/test-support/authorization-fixture";
import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

const ctx = vi.hoisted(() => ({ workspaceId: "", userId: "", roleKey: "owner" }));

vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: vi.fn(async () => ({
    organization: { id: ctx.workspaceId, name: "Auth", slug: "auth" },
    user: { id: ctx.userId, email: "auth@example.test", name: "Auth User", image: null },
    membership: { id: "member", role: ctx.roleKey },
    role: ctx.roleKey,
    roleKey: ctx.roleKey,
    session: {},
  })),
  getWorkspaceContextOrNull: vi.fn(async () => null),
}));
vi.mock("@/i18n/server", () => ({ getTranslations: vi.fn(async () => (key: string) => key) }));

import { getBuilderData, previewWorkflowPayload, searchBuilderOptions } from "./builder-data";

const trigger = { event: "application.created" } as never;

describe.skipIf(!runPipelineIntegration)("automation builder: role scope (database)", () => {
  let fx: AuthorizationFixture;

  function actAs(key: ActorKey) {
    ctx.workspaceId = fx.workspaceId;
    ctx.userId = fx.users[key];
    ctx.roleKey = fx.roleKeys[key];
  }

  beforeAll(async () => {
    fx = await createAuthorizationFixture();
    // Interviews the fixture may add are irrelevant here; use one per job.
    await db.delete(interviews).where(eq(interviews.workspaceId, fx.workspaceId));
    await db.insert(interviews).values([
      { workspaceId: fx.workspaceId, applicationId: fx.applicationAB.onA, candidateId: fx.candidateAB, jobId: fx.jobA, title: "On A", scheduledAt: new Date(Date.now() + 86_400_000) },
      { workspaceId: fx.workspaceId, applicationId: fx.applicationAB.onB, candidateId: fx.candidateAB, jobId: fx.jobB, title: "On B", scheduledAt: new Date(Date.now() + 86_400_000) },
    ]);
  });
  afterAll(async () => {
    await fx?.cleanup();
  });

  const ids = async (kind: "candidates" | "jobs") =>
    (await searchBuilderOptions({ kind })).items.map((item) => item.id);

  it("offers a restricted role only candidates, jobs and interviews it can open", async () => {
    actAs("scoped");
    const candidateIds = await ids("candidates");
    expect(candidateIds).toEqual(expect.arrayContaining([fx.candidateA, fx.candidateAB]));
    expect(candidateIds).not.toContain(fx.candidateB);
    const jobIds = await ids("jobs");
    expect(jobIds).toContain(fx.jobA);
    expect(jobIds).not.toContain(fx.jobB);
    const found = (await searchBuilderOptions({ kind: "interviews" })).items.map((item) => item.label);
    expect(found).toEqual(["On A"]);
    const initial = await getBuilderData();
    expect(initial.interviews).toHaveLength(1);
    expect(initial.jobs.map((job) => job.id)).not.toContain(fx.jobB);
  });

  it("offers a restricted role only the stages of jobs it can open", async () => {
    const stageA = fx.stagesA.applied!.id;
    const stageB = fx.stagesB.applied!.id;
    const search = async (input: { jobId?: string; id?: string }) =>
      (await searchBuilderOptions({ kind: "stages", ...input })).items.map((item) => item.id);

    actAs("scoped");
    const initial = (await getBuilderData()).stages;
    expect(initial.map((stage) => stage.jobId)).toContain(fx.jobA);
    expect(initial.map((stage) => stage.jobId)).not.toContain(fx.jobB);
    expect(await search({ jobId: fx.jobA })).toContain(stageA);
    expect(await search({ jobId: fx.jobB })).toEqual([]);
    expect(await search({ id: stageB })).toEqual([]);

    actAs("full");
    expect(await search({ id: stageB })).toEqual([stageB]);
    expect((await getBuilderData()).stages.map((stage) => stage.jobId)).toContain(fx.jobB);
  });

  it("does not resolve or preview an out-of-scope candidate by id", async () => {
    actAs("scoped");
    expect((await searchBuilderOptions({ kind: "candidates", id: fx.candidateB })).items).toEqual([]);
    await expect(previewWorkflowPayload({ candidateId: fx.candidateB, trigger })).rejects.toThrow("noCandidateToPreview");
    // Of a candidate on two jobs, only the application in scope is shown.
    expect(await previewWorkflowPayload({ candidateId: fx.candidateAB, trigger })).toMatchObject({ jobId: fx.jobA });
  });

  it("previews the newer triggers with ids only, inside the same scope", async () => {
    actAs("scoped");
    for (const event of ["candidate.note_added", "candidate.tag_added", "offer.sent", "application.owner_changed"] as const) {
      await expect(previewWorkflowPayload({ candidateId: fx.candidateB, trigger: { event } })).rejects.toThrow("noCandidateToPreview");
      const sample = await previewWorkflowPayload({ candidateId: fx.candidateAB, trigger: { event } });
      expect(JSON.stringify(sample)).not.toContain(fx.jobB);
      expect(JSON.stringify(sample)).not.toContain("Shared");
      expect(JSON.stringify(sample)).not.toContain("@");
    }
  });

  it("shows everything to an unrestricted role and nobody to one that cannot view candidates", async () => {
    actAs("full");
    expect(await ids("candidates")).toEqual(expect.arrayContaining([fx.candidateA, fx.candidateB, fx.candidateAB]));
    expect(await ids("jobs")).toContain(fx.jobB);

    actAs("none");
    const [role] = await db.select().from(customRoles).where(eq(customRoles.key, fx.roleKeys.none));
    expect(role!.permissions).not.toContain("candidates:view");
    expect(await ids("candidates")).toEqual([]);
  });
});
