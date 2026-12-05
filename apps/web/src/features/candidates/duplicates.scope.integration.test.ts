import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";

import { applications, auditLogs, candidateDuplicateDismissals, candidates, db } from "@harly/db";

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

import { findSuspectDuplicates } from "./data";
import {
  dismissDuplicatePair,
  listDismissedDuplicates,
  restoreDuplicatePair,
} from "./duplicate-dismissals";
import { detectCandidateDuplicatesForWorkspace } from "./duplicate-detection";

describe.skipIf(!runPipelineIntegration)("duplicate candidates (database)", () => {
  let fx: AuthorizationFixture;
  const tag = randomUUID().slice(0, 8);
  const last = `Quill${tag}`;
  const email = `dana.${tag}@example.test`;
  let target: string;
  let sameEmail: string; // different name, same mailbox written differently, on job A
  let reversedName: string; // "Quill Dana" on job B only
  let sameLastName: string; // different first name, same last name, on job A
  let sameFirstName: string; // same first name, different last name, on job A

  function actAs(key: ActorKey) {
    ctx.workspaceId = fx.workspaceId;
    ctx.userId = fx.users[key];
    ctx.roleKey = fx.roleKeys[key];
  }

  async function addCandidate(firstName: string, lastName: string, candidateEmail: string, jobId?: string) {
    const [row] = await db
      .insert(candidates)
      .values({ workspaceId: fx.workspaceId, firstName, lastName, email: candidateEmail })
      .returning({ id: candidates.id });
    if (jobId) {
      const stage = jobId === fx.jobA ? fx.stagesA.applied! : fx.stagesB.applied!;
      await db
        .insert(applications)
        .values({ workspaceId: fx.workspaceId, candidateId: row!.id, jobId, currentStageId: stage.id });
    }
    return row!.id;
  }

  const ids = (rows: { candidateId: string }[]) => rows.map((row) => row.candidateId).sort();

  beforeAll(async () => {
    fx = await createAuthorizationFixture();
    target = await addCandidate("Dana", last, email, fx.jobA);
    sameEmail = await addCandidate("D.", `Other${tag}`, `DANA.${tag}+jobs@Example.test`, fx.jobA);
    reversedName = await addCandidate(last, "Dana", `reversed.${tag}@example.test`, fx.jobB);
    sameLastName = await addCandidate("Ana", last, `ana.${tag}@example.test`, fx.jobA);
    sameFirstName = await addCandidate("Dana", `Mendez${tag}`, `mendez.${tag}@example.test`, fx.jobA);
  });

  afterAll(async () => {
    await fx?.cleanup();
  });

  it("matches shared email and full name, never only a first or last name", async () => {
    actAs("full");
    const rows = await findSuspectDuplicates(target, fx.workspaceId);
    expect(ids(rows)).toEqual([sameEmail, reversedName].sort());
    expect(rows.find((row) => row.candidateId === sameEmail)).toMatchObject({
      confidence: "high",
      reasons: ["email"],
    });
    expect(rows.find((row) => row.candidateId === reversedName)).toMatchObject({
      confidence: "medium",
      reasons: ["name"],
    });
    expect(ids(rows)).not.toContain(sameLastName);
    expect(ids(rows)).not.toContain(sameFirstName);
  });

  it("does not show candidates outside a restricted caller's scope", async () => {
    actAs("scoped");
    expect(ids(await findSuspectDuplicates(target, fx.workspaceId))).toEqual([sameEmail]);
  });

  it("treats % and _ in names literally", async () => {
    actAs("full");
    const wildcard = await addCandidate("%", "_", `wild.${tag}@example.test`, fx.jobA);
    expect(await findSuspectDuplicates(wildcard, fx.workspaceId)).toEqual([]);
  });

  it("does not look across workspaces", async () => {
    actAs("full");
    expect(await findSuspectDuplicates(target, fx.otherWorkspaceCandidate.workspaceId)).toEqual([]);
    const outsider = await dismissDuplicatePair({
      workspaceId: fx.workspaceId,
      actorId: fx.users.full,
      candidateId: target,
      otherCandidateId: fx.otherWorkspaceCandidate.candidateId,
    });
    expect(outsider).toBe(false);
  });

  it("remembers 'not a duplicate' for both sides, audits it and can undo it", async () => {
    actAs("full");
    const pair = { workspaceId: fx.workspaceId, actorId: fx.users.full };
    expect(await dismissDuplicatePair({ ...pair, candidateId: target, otherCandidateId: sameEmail })).toBe(true);
    // Repeating the decision is harmless.
    expect(await dismissDuplicatePair({ ...pair, candidateId: sameEmail, otherCandidateId: target })).toBe(true);

    expect(ids(await findSuspectDuplicates(target, fx.workspaceId))).toEqual([reversedName]);
    expect(ids(await findSuspectDuplicates(sameEmail, fx.workspaceId))).not.toContain(target);
    expect(
      await db
        .select({ id: candidateDuplicateDismissals.id })
        .from(candidateDuplicateDismissals)
        .where(eq(candidateDuplicateDismissals.workspaceId, fx.workspaceId)),
    ).toHaveLength(1);
    expect(
      await db
        .select({ id: auditLogs.id })
        .from(auditLogs)
        .where(and(eq(auditLogs.workspaceId, fx.workspaceId), eq(auditLogs.action, "candidate.duplicate_dismissed"))),
    ).toHaveLength(1);

    expect(ids(await listDismissedDuplicates(target, fx.workspaceId))).toEqual([sameEmail]);

    await restoreDuplicatePair({ ...pair, candidateId: sameEmail, otherCandidateId: target });
    expect(ids(await findSuspectDuplicates(target, fx.workspaceId))).toEqual([sameEmail, reversedName].sort());
    expect(await listDismissedDuplicates(target, fx.workspaceId)).toEqual([]);
  });

  it("lists dismissed pairs only for candidates the caller may see", async () => {
    const pair = { workspaceId: fx.workspaceId, actorId: fx.users.full, candidateId: target };
    await dismissDuplicatePair({ ...pair, otherCandidateId: reversedName });
    actAs("scoped");
    expect(await listDismissedDuplicates(target, fx.workspaceId)).toEqual([]);
    actAs("full");
    expect(ids(await listDismissedDuplicates(target, fx.workspaceId))).toEqual([reversedName]);
  });

  it("keeps dismissed pairs out of the AI-assisted detector too", async () => {
    // Everything left for the target is either dismissed or identity based, so no model call is needed.
    await restoreDuplicatePair({
      workspaceId: fx.workspaceId,
      actorId: fx.users.full,
      candidateId: target,
      otherCandidateId: reversedName,
    });
    await dismissDuplicatePair({
      workspaceId: fx.workspaceId,
      actorId: fx.users.full,
      candidateId: target,
      otherCandidateId: reversedName,
    });
    const matches = await detectCandidateDuplicatesForWorkspace({
      workspaceId: fx.workspaceId,
      candidateId: target,
      config: {} as never,
    });
    expect(matches.map((match) => match.candidateId)).toEqual([sameEmail]);
    expect(matches[0]).toMatchObject({ confidence: "high", reasons: ["email"] });
  });
});
