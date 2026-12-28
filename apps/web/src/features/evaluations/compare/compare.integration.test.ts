import { randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  activityEvents,
  aiEvaluations,
  applications,
  candidateFiles,
  candidates,
  customRoles,
  db,
  evaluationCriteria,
  evaluationCriterionResults,
  evaluationRubrics,
  hiringDecisions,
  scorecards,
  tasks,
  workspaceSettings,
} from "@harly/db";

import { loadReviewPanel, requestHumanReview } from "@/features/portal/human-review";
import { resumeChangedSince } from "@/features/evaluations/resume-changed";
import { addMember, removeUsers } from "@/test-support/member-fixture";
import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

import { buildReadTools } from "@/lib/ai/agent/tools";
import { buildWriteTools } from "@/lib/ai/agent/write-tools";
import { candidatesTools } from "@/lib/mcp/tools/candidates";
import { PERMISSIONS } from "@/features/workspaces/permissions";

import { recordDecisionAlongside } from "./alongside";
import { loadComparison } from "./data";
import { recordDecision } from "./decisions";

const session = vi.hoisted(() => ({ userId: "", workspaceId: "", role: "admin" }));
vi.mock("server-only", () => ({}));
vi.mock("@/features/workspaces/context", () => {
  const context = async () => ({
    organization: { id: session.workspaceId, name: "Fixture", slug: "fixture" },
    user: { id: session.userId, email: "viewer@example.test", name: "Viewer" },
    membership: { id: "m", role: session.role },
    role: session.role,
    roleKey: session.role,
    session: {},
  });
  return { getWorkspaceContext: vi.fn(context), getWorkspaceContextOrNull: vi.fn(context) };
});

describe.skipIf(!runPipelineIntegration)("compare candidates and record decisions (database)", () => {
  let fx: PipelineFixture;
  let admin: string;
  let panelist: string;
  let limited: string;
  let v1: string;
  let v2: string;
  const people: { applicationId: string; candidateId: string }[] = [];

  const as = (userId: string, role: string) => Object.assign(session, { userId, role });
  const ids = () => people.map((p) => p.applicationId);
  const compare = () => loadComparison(fx.jobId, ids());

  async function rubric(version: number, status: string, goLabel: string) {
    const [row] = await db
      .insert(evaluationRubrics)
      .values({ workspaceId: fx.workspaceId, jobId: fx.jobId, version, status, configHash: `h${version}` })
      .returning({ id: evaluationRubrics.id });
    await db.insert(evaluationCriteria).values([
      { rubricId: row!.id, key: "go", label: goLabel, type: "skill", importance: "required", weight: 1, position: 0 },
      { rubricId: row!.id, key: "secret", label: "PRIVATE-CRITERION", type: "skill", importance: "preferred", weight: 1, position: 1, isPrivate: true },
    ]);
    return row!.id;
  }

  async function person(first: string, rubricId: string) {
    const [candidate] = await db
      .insert(candidates)
      .values({ workspaceId: fx.workspaceId, firstName: first, lastName: "Example", email: `${first}-${randomUUID().slice(0, 6)}@example.test` })
      .returning({ id: candidates.id });
    const [application] = await db
      .insert(applications)
      .values({ workspaceId: fx.workspaceId, candidateId: candidate!.id, jobId: fx.jobId, currentStageId: fx.stages.applied!.id })
      .returning({ id: applications.id });
    const [evaluation] = await db
      .insert(aiEvaluations)
      .values({
        workspaceId: fx.workspaceId, candidateId: candidate!.id, applicationId: application!.id, jobId: fx.jobId,
        rubricId, source: "ai", provider: "openai", modelId: "synthetic", score: 71, recommendation: "yes",
        summary: "s", criteria: [{ key: "go" }], updatedAt: new Date("2026-03-01"),
      })
      .returning({ id: aiEvaluations.id });
    await db.insert(evaluationCriterionResults).values(
      ["go", "secret"].map((key) => ({
        evaluationId: evaluation!.id, criterionKey: key, label: key, status: "met" as const, weight: 1,
        evidence: `${first} Example wrote services (${first}@mail.test)`,
      })),
    );
    people.push({ applicationId: application!.id, candidateId: candidate!.id });
  }

  const card = (index: number, authorId: string, rating: number) =>
    db.insert(scorecards).values({
      workspaceId: fx.workspaceId, candidateId: people[index]!.candidateId, applicationId: people[index]!.applicationId,
      authorId, rating: "mixed", rubricId: index === 0 ? v2 : v1, comment: "CARD-COMMENT",
      criteria: [
        { key: "go", label: "Go", rating, note: "CARD-NOTE" },
        { key: "secret", label: "PRIVATE-CRITERION", rating, private: true },
      ],
    });

  const decide = async (index: number, extra: Partial<Parameters<typeof recordDecision>[0]> = {}) => {
    const seen = (await compare()).people.find((p) => p.applicationId === people[index]!.applicationId);
    return recordDecision({
      id: randomUUID(), jobId: fx.jobId, comparedIds: ids(), applicationId: people[index]!.applicationId,
      outcome: "advance", rationale: "Strong evidence", digest: seen?.digest ?? "", ...extra,
    });
  };

  beforeAll(async () => {
    fx = await createPipelineFixture();
    session.workspaceId = fx.workspaceId;
    admin = await addMember(fx.workspaceId, "admin", "cmp-admin");
    await db.insert(customRoles).values([
      { workspaceId: fx.workspaceId, key: "cmp-panel", name: "Panel", permissions: ["candidates:view", "candidates:move", "collab:write"], scope: { jobAccess: "all", departments: [], regions: [] } },
      { workspaceId: fx.workspaceId, key: "cmp-limited", name: "Limited", permissions: ["candidates:view"], scope: { jobAccess: "assigned", departments: [], regions: [] } },
    ]);
    panelist = await addMember(fx.workspaceId, "cmp-panel", "cmp-panel");
    limited = await addMember(fx.workspaceId, "cmp-limited", "cmp-limited");
    v1 = await rubric(1, "archived", "Knows Go");
    v2 = await rubric(2, "published", "Runs Go in production");
    await person("Ada", v2);
    await person("Grace", v1);
    await card(0, admin, 4);
    await card(0, panelist, 2);
    await card(1, admin, 3);
  });

  afterAll(async () => {
    await db.delete(scorecards).where(eq(scorecards.workspaceId, fx.workspaceId));
    await fx?.cleanup();
    await removeUsers([admin, panelist, limited]);
  });

  it("puts verdicts and ratings apart, keeps versions apart and ranks nothing", async () => {
    as(admin, "admin");
    const result = await compare();
    expect(result.people.map((p) => [p.name, p.version, p.facts?.score])).toEqual([["Ada Example", 2, 71], ["Grace Example", 1, 71]]);
    expect(result.mixedVersions).toBe(true);
    const go = result.criteria.filter((c) => c.id.startsWith("go#"));
    expect(go.map((c) => c.label).sort()).toEqual(["Knows Go", "Runs Go in production"]);
    const current = go.find((c) => c.label === "Runs Go in production")!;
    expect(current.cells[people[1]!.applicationId]).toBeNull();
    expect(current.cells[people[0]!.applicationId]).toMatchObject({ verdict: "met", spread: true });
    expect(current.cells[people[0]!.applicationId]!.ratings.map((r) => r.rating).sort()).toEqual([2, 4]);
    expect(JSON.stringify(result)).not.toMatch(/CARD-COMMENT|CARD-NOTE|recommendation|rank|total/);
  });

  it("keeps private criteria, names and another job's people from who may not have them", async () => {
    as(panelist, "cmp-panel");
    expect(JSON.stringify(await compare())).not.toContain("PRIVATE-CRITERION");

    as(admin, "admin");
    await db.insert(workspaceSettings).values({ organizationId: fx.workspaceId, aiResumeAnonymization: true })
      .onConflictDoUpdate({ target: workspaceSettings.organizationId, set: { aiResumeAnonymization: true } });
    const masked = await compare();
    expect(masked.people.map((p) => p.name)).toEqual(["#1", "#2"]);
    const quotes = JSON.stringify(masked.criteria);
    expect(quotes).not.toMatch(/Ada|Grace|@mail\.test/);
    await db.update(workspaceSettings).set({ aiResumeAnonymization: false }).where(eq(workspaceSettings.organizationId, fx.workspaceId));

    as(limited, "cmp-limited");
    await expect(compare()).rejects.toThrow();
    as(admin, "admin");
    const other = await fx.addJob();
    expect((await loadComparison(other.jobId, ids())).people).toEqual([]);
  });

  it("shows nothing of the others to someone who still owes feedback, and takes no decision", async () => {
    await db.update(workspaceSettings).set({ blindFeedbackStrict: true }).where(eq(workspaceSettings.organizationId, fx.workspaceId));
    const { interviewFeedbackRequests } = await import("@harly/db");
    await db.insert(interviewFeedbackRequests).values({
      workspaceId: fx.workspaceId, applicationId: people[1]!.applicationId, userId: panelist, dueAt: new Date(),
    });
    as(panelist, "cmp-panel");
    const result = await compare();
    const owed = result.people[1]!;
    expect(owed).toMatchObject({ hidden: true, facts: null, overall: [] });
    expect(result.criteria.every((c) => !c.cells[owed.applicationId]?.verdict && !(c.cells[owed.applicationId]?.ratings.length))).toBe(true);
    expect(await decide(1)).toEqual({ ok: false, reason: "hidden" });
    await db.delete(interviewFeedbackRequests).where(eq(interviewFeedbackRequests.workspaceId, fx.workspaceId));
    await db.update(workspaceSettings).set({ blindFeedbackStrict: false }).where(eq(workspaceSettings.organizationId, fx.workspaceId));
  });

  it("records what was decided and seen, appends corrections, and moves nobody", async () => {
    as(admin, "admin");
    const before = await db.select().from(applications).where(eq(applications.id, people[0]!.applicationId));
    const id = randomUUID();
    expect(await decide(0, { id })).toEqual({ ok: true, id });
    // The same form sent twice.
    const seen = (await compare()).people[0]!;
    expect(await decide(0, { id, digest: seen.digest })).toEqual({ ok: true, id });
    expect(await decide(0, { rationale: "  " })).toEqual({ ok: false, reason: "rationale_required" });
    expect(await decide(0, { outcome: "do_not_proceed" })).toEqual({ ok: false, reason: "reason_required" });
    expect(await decide(0, { outcome: "do_not_proceed", rejectionReasonCode: "other", rationale: "Correction" })).toMatchObject({ ok: true });

    const rows = await db.select().from(hiringDecisions).where(eq(hiringDecisions.applicationId, people[0]!.applicationId)).orderBy(hiringDecisions.createdAt);
    expect(rows.map((r) => [r.outcome, r.rationale])).toEqual([["advance", "Strong evidence"], ["do_not_proceed", "Correction"]]);
    expect(rows[0]!.rubricId).toBe(v2);
    const snapshot = JSON.stringify(rows[0]!.snapshot);
    expect(snapshot).toContain("Runs Go in production");
    // Only this person's column is kept.
    expect(snapshot).not.toContain("Grace");
    expect(await db.select().from(applications).where(eq(applications.id, people[0]!.applicationId))).toEqual(before);
    expect((await compare()).people[0]!.decisions.map((d) => d.outcome)).toEqual(["do_not_proceed", "advance"]);

    // Somebody who has not given feedback on it reads the outcome, not the reasons.
    await db.delete(scorecards).where(and(eq(scorecards.applicationId, people[0]!.applicationId), eq(scorecards.authorId, panelist)));
    as(panelist, "cmp-panel");
    const theirs = (await compare()).people[0]!.decisions;
    expect(theirs.every((d) => d.rationale === null && d.seen.length === 0)).toBe(true);
  });

  it("asks to look again when what was on screen has changed", async () => {
    as(admin, "admin");
    const digest = (await compare()).people[1]!.digest;
    await db.update(aiEvaluations).set({ score: 12 }).where(eq(aiEvaluations.applicationId, people[1]!.applicationId));
    expect(await decide(1, { digest })).toEqual({ ok: false, reason: "changed" });
  });

  it("refuses without permission to move, and to reject", async () => {
    as(limited, "cmp-limited");
    await expect(decide(0)).rejects.toThrow();
    as(panelist, "cmp-panel");
    await expect(
      recordDecision({ id: randomUUID(), jobId: fx.jobId, comparedIds: ids(), applicationId: people[0]!.applicationId, outcome: "do_not_proceed", rationale: "x", digest: "" }),
    ).rejects.toThrow();
  });

  it("writes down a decision made while rejecting or offering, without a comparison", async () => {
    as(admin, "admin");
    const who = people[1]!.applicationId;
    const before = await db.select().from(hiringDecisions).where(eq(hiringDecisions.applicationId, who));
    expect(await recordDecisionAlongside({ applicationId: who, outcome: "hire", rationale: "Offer agreed" })).toMatchObject({ ok: true });
    const after = await db.select().from(hiringDecisions).where(eq(hiringDecisions.applicationId, who));
    expect(after).toHaveLength(before.length + 1);
    expect(after.find((row) => row.rationale === "Offer agreed")).toMatchObject({ outcome: "hire", decidedById: admin });
    // The reason is still required, and rejecting still needs its own permission.
    expect(await recordDecisionAlongside({ applicationId: who, outcome: "hire", rationale: " " })).toEqual({ ok: false, reason: "rationale_required" });
    as(panelist, "cmp-panel");
    await expect(recordDecisionAlongside({ applicationId: who, outcome: "do_not_proceed", rationale: "x" })).rejects.toThrow();
  });

  it("marks a newer resume without touching the score", async () => {
    const who = people[0]!;
    const file = (contentHash: string, at: string) =>
      db.insert(candidateFiles).values({
        workspaceId: fx.workspaceId, candidateId: who.candidateId, fileName: "cv.pdf",
        fileUrl: `synthetic/${randomUUID()}.pdf`, contentHash, createdAt: new Date(at),
      });
    const changed = () => resumeChangedSince(fx.workspaceId, [who.applicationId]);
    await file("first", "2026-02-01");
    expect((await changed()).size).toBe(0);
    await file("first", "2026-04-01");
    expect((await changed()).size).toBe(0);
    await file("second", "2026-05-01");
    expect([...(await changed())]).toEqual([who.applicationId]);
    const [row] = await db.select().from(aiEvaluations).where(eq(aiEvaluations.applicationId, who.applicationId));
    expect(row!.score).toBe(71);
  });

  it("offers a review only with a notice, once, and the same while a rejection is held", async () => {
    const who = people[1]!;
    const principal = { workspaceId: fx.workspaceId, candidateId: who.candidateId };
    expect(await loadReviewPanel(principal, who.applicationId)).toBeNull();
    expect(await requestHumanReview(principal, who.applicationId, "x")).toEqual({ ok: false, reason: "unavailable" });

    await db.update(workspaceSettings).set({
      careerPageConfig: { compliance: { notices: { aiInHiring: { enabled: true, text: "Software helps.", placement: "both" } } } },
    }).where(eq(workspaceSettings.organizationId, fx.workspaceId));
    await db.update(applications).set({ status: "rejected", rejectedAt: new Date(), ownerId: admin }).where(eq(applications.id, who.applicationId));

    expect((await loadReviewPanel(principal, who.applicationId))!.requestedAt).toBeNull();
    const both = await Promise.all([
      requestHumanReview(principal, who.applicationId, "Please look again"),
      requestHumanReview(principal, who.applicationId, "Please look again"),
    ]);
    expect(both).toEqual([{ ok: true }, { ok: true }]);
    const made = await db.select().from(tasks).where(eq(tasks.applicationId, who.applicationId));
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({ ownerId: admin, description: expect.stringContaining("Please look again") });
    expect((await loadReviewPanel(principal, who.applicationId))!.requestedAt).toBeInstanceOf(Date);
    expect(await db.select().from(activityEvents).where(and(eq(activityEvents.entityId, who.applicationId), eq(activityEvents.type, "application.human_review_requested")))).toHaveLength(1);
    // Somebody else's application.
    expect(await requestHumanReview({ ...principal, candidateId: people[0]!.candidateId }, who.applicationId, "x")).toEqual({ ok: false, reason: "unavailable" });
  });

  const mcp = async <T>(name: string, input: Record<string, unknown>) => {
    const tool = candidatesTools.find((entry) => entry.name === name)!;
    return (await tool.run(tool.input.parse(input) as never, {
      workspaceId: fx.workspaceId, userId: session.userId, appOrigin: "https://harly.example.test",
    } as never)) as T;
  };
  type McpCompare = {
    compared: { applicationId: string; name: string; decisionDigest?: string; untrusted_text: object }[];
    criteria: { label: string; byApplication: Record<string, { verdict: string | null } | null> }[];
  };

  it("gives MCP the screen's verdicts in the order asked, masked and without private criteria as there", async () => {
    as(admin, "admin");
    const reversed = [...ids()].reverse();
    const result = await mcp<McpCompare>("candidates_compare", { applicationIds: reversed });
    expect(result.compared.map((p) => p.applicationId)).toEqual(reversed);
    expect(result.criteria.map((c) => c.label)).toContain("Runs Go in production");
    as(panelist, "cmp-panel");
    expect(JSON.stringify(await mcp("candidates_compare", { applicationIds: ids() }))).not.toContain("PRIVATE-CRITERION");
    as(admin, "admin");
    await db.insert(workspaceSettings).values({ organizationId: fx.workspaceId, aiResumeAnonymization: true })
      .onConflictDoUpdate({ target: workspaceSettings.organizationId, set: { aiResumeAnonymization: true } });
    const masked = await mcp<McpCompare>("candidates_compare", { applicationIds: ids() });
    expect(masked.compared.map((p) => [p.name, p.untrusted_text])).toEqual([["#1", {}], ["#2", {}]]);
    expect(JSON.stringify(masked.criteria)).not.toMatch(/Ada|Grace|@mail\.test/);
    await db.update(workspaceSettings).set({ aiResumeAnonymization: false }).where(eq(workspaceSettings.organizationId, fx.workspaceId));
  });

  it("records a decision through MCP only for who may, against what was compared, once", async () => {
    as(admin, "admin");
    const seen = await mcp<McpCompare>("candidates_compare", { applicationIds: ids() });
    const input = {
      applicationId: people[0]!.applicationId, comparedApplicationIds: ids(), outcome: "hold",
      rationale: "Waiting for the second interview", requestId: randomUUID(),
      decisionDigest: seen.compared[0]!.decisionDigest!,
    };
    const stored = () => db.select().from(hiringDecisions).where(eq(hiringDecisions.id, input.requestId));
    await expect(mcp("applications_record_decision", { ...input, decisionDigest: "stale" })).rejects.toThrow(/changed/);
    as(limited, "cmp-limited");
    await expect(mcp("applications_record_decision", input)).rejects.toThrow();
    expect(await stored()).toEqual([]);
    as(admin, "admin");
    await mcp("applications_record_decision", input);
    await mcp("applications_record_decision", { ...input, decisionDigest: (await compare()).people[0]!.digest });
    expect(await stored()).toHaveLength(1);
  });

  it("answers the assistant with the same verdicts and never applies a change itself", async () => {
    as(admin, "admin");
    const tools = buildReadTools({ workspaceId: fx.workspaceId, userId: admin, permissions: [...PERMISSIONS] }) as unknown as Record<
      string,
      { execute: (input: unknown, options: unknown) => Promise<unknown> }
    >;
    const why = (await tools.getCandidateScore!.execute({ applicationId: people[0]!.applicationId }, {})) as {
      criteriaVersion: number;
      verdicts: { criterion: string; verdict: string }[];
    };
    expect(why.criteriaVersion).toBe(2);
    expect(why.verdicts).toContainEqual(expect.objectContaining({ criterion: "Runs Go in production", verdict: "met" }));
    const side = (await tools.compareCandidates!.execute({ applicationIds: ids() }, {})) as { compared: { verdicts: unknown[] }[] };
    expect(side.compared.map((p) => p.verdicts.length)).toEqual([2, 2]);
    // "Reject everyone under 50": the chat has no way to do it without the person's confirmation.
    const writes = buildWriteTools([...PERMISSIONS]) as unknown as Record<string, { execute?: unknown }>;
    expect(writes.rejectCandidate).toBeDefined();
    expect(Object.values(writes).filter((tool) => tool.execute)).toEqual([]);
  });
});
