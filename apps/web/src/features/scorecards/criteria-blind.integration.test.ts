import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { z } from "zod";

import {
  activityEvents,
  aiEvaluations,
  auditLogs,
  customRoles,
  db,
  domainEventOutbox,
  emailOutbox,
  interviewFeedbackRequests,
  interviews,
  jobHiringTeam,
  notifications,
  scorecards,
  workspaceSettings,
} from "@harly/db";

import { createInterviewFixture, type InterviewFixture } from "@/features/interviews/test-fixture";
import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

const ctx = vi.hoisted(() => ({ workspaceId: "", userId: "", roleKey: "owner" }));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined }),
}));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
vi.mock("@/server/webhooks/dispatch", () => ({ dispatchDueWebhooks: vi.fn(async () => undefined) }));
vi.mock("@/features/workspaces/context", () => {
  const context = async () => ({
    organization: { id: ctx.workspaceId, name: "Blind", slug: "blind" },
    user: { id: ctx.userId, email: `${ctx.userId}@example.test`, name: ctx.userId, image: null },
    membership: { id: "member", role: ctx.roleKey },
    role: ctx.roleKey,
    roleKey: ctx.roleKey,
    session: {},
  });
  return { getWorkspaceContext: vi.fn(context), getWorkspaceContextOrNull: vi.fn(context) };
});

import { getCandidateProfile } from "@/features/candidates/data";
import { publishDraft, saveDraft, getCriteria } from "@/features/evaluations/criteria";
import { getScorecardSetupAction } from "@/features/evaluations/scorecard-actions";
import { getPipelineData } from "@/features/pipeline/data";
import { listRankedApplications } from "@/features/pipeline/ranking";
import { loadReviewCard } from "@/features/review-session/card";
import { resolveActorAccess } from "@/features/workspaces/actor-access";
import { buildReadTools } from "@/lib/ai/agent/tools";
import { MCP_TOOLS } from "@/lib/mcp/tools";
import { evaluateToolAccess } from "@/lib/mcp/server/policy";

import { createScorecardForApi, listScorecardsForApi, serializeScorecard } from "./service";

const OTHER_COMMENT = "canary-comment-9f31";
const OTHER_NOTE = "canary-note-7c02";
const SUMMARY = "canary-summary-5b84";

describe.skipIf(!runPipelineIntegration)("criteria scorecards and blind feedback", () => {
  let fx: InterviewFixture;
  let author: string;
  /** Decision makers: one owes feedback, one does not. */
  let owingBoss: string;
  let freeBoss: string;
  /** An interviewer who owes feedback, and one without job access. */
  let owingPanelist: string;
  let outsider: string;
  let interviewId: string;
  let second: string;
  let publicKey: string;
  let privateKey: string;
  const roles = new Map<string, string>();

  const actAs = (userId: string) => Object.assign(ctx, { userId, roleKey: roles.get(userId) });
  const strict = (on: boolean, enabled = true) =>
    db
      .update(workspaceSettings)
      .set({ blindFeedbackStrict: on, blindFeedbackEnabled: enabled })
      .where(eq(workspaceSettings.organizationId, fx.workspaceId));

  async function add(role: string) {
    const id = await fx.addMember({ role });
    roles.set(id, role);
    await db.insert(jobHiringTeam).values({ workspaceId: fx.workspaceId, jobId: fx.jobId, userId: id, role: "interviewer" });
    return id;
  }

  const give = (actorUserId: string, values: Partial<Parameters<typeof createScorecardForApi>[0]["values"]> = {}, expectedUpdatedAt?: string | null) =>
    createScorecardForApi({
      workspaceId: fx.workspaceId,
      actorUserId,
      values: { candidateId: fx.candidateId, applicationId: fx.applicationId, rating: "strong", ...values },
      expectedUpdatedAt,
    });

  async function publish(labels: Array<{ label: string; isPrivate?: boolean; description?: string }>) {
    const owner = ctx.userId;
    actAs(fx.userId);
    const current = await getCriteria(fx.jobId);
    const draft = await saveDraft(
      fx.jobId,
      labels.map((item) => ({ type: "skill" as const, importance: "preferred" as const, weight: 50, aliases: [], ...item })),
      current.draft?.updatedAt ?? null,
    );
    await publishDraft(fx.jobId, { expectedUpdatedAt: draft.updatedAt });
    ctx.userId = owner;
    return (await getCriteria(fx.jobId)).published!;
  }

  beforeAll(async () => {
    fx = await createInterviewFixture();
    ctx.workspaceId = fx.workspaceId;
    roles.set(fx.userId, "owner");
    actAs(fx.userId);
    await db.insert(customRoles).values({
      workspaceId: fx.workspaceId,
      key: "outsider",
      name: "Outsider",
      permissions: ["candidates:view", "interviews:feedback"],
    });
    await db.insert(workspaceSettings).values({ organizationId: fx.workspaceId }).onConflictDoNothing();
    author = await add("recruiter");
    owingBoss = await add("recruiter");
    freeBoss = await add("recruiter");
    owingPanelist = await add("interviewer");
    outsider = await add("outsider");
    const [interview] = await db
      .insert(interviews)
      .values({
        workspaceId: fx.workspaceId,
        applicationId: fx.applicationId,
        candidateId: fx.candidateId,
        jobId: fx.jobId,
        interviewerId: owingPanelist,
        scheduledAt: new Date(Date.now() - 86_400_000),
        status: "completed",
      })
      .returning({ id: interviews.id });
    interviewId = interview!.id;
    // Comparing takes two.
    second = (await fx.addApplication({ stageId: fx.stages.applied!.id })).applicationId;
    for (const userId of [owingBoss, owingPanelist]) {
      await db.insert(interviewFeedbackRequests).values({
        workspaceId: fx.workspaceId,
        interviewId,
        userId,
        dueAt: new Date(),
      });
    }
    await publish([
      { label: "Public systems design" },
      { label: "Private stamina", isPrivate: true, description: "Private guidance text" },
    ]);
    actAs(fx.userId);
    const setup = (await getScorecardSetupAction({ applicationId: fx.applicationId }))!;
    [publicKey, privateKey] = setup.criteria!.items.map((item) => item.key) as [string, string];
    await db.insert(aiEvaluations).values({
      workspaceId: fx.workspaceId,
      candidateId: fx.candidateId,
      applicationId: fx.applicationId,
      jobId: fx.jobId,
      provider: "test",
      modelId: "test",
      score: 87,
      recommendation: "yes",
      summary: SUMMARY,
    });
  });
  afterAll(async () => {
    await fx?.cleanup();
  });

  it("shows a member without job access only public labels and no guidance", async () => {
    actAs(outsider);
    const setup = (await getScorecardSetupAction({ applicationId: fx.applicationId }))!;
    expect(setup.criteria).toMatchObject({ withheld: true, items: [{ label: "Public systems design", guidance: null }] });
    expect(JSON.stringify(setup)).not.toMatch(/Private (stamina|guidance)/);
    // Naming the private key does not reveal its label.
    const card = await give(outsider, { criteria: [{ key: privateKey, label: "guess", rating: 2 }] });
    expect(card.criteria).toEqual([{ label: "guess", rating: 2 }]);
    await db.delete(scorecards).where(eq(scorecards.id, card.id));
  });

  it("stores labels from the pinned version, keeps them when criteria change and when none are sent", async () => {
    actAs(author);
    const setup = (await getScorecardSetupAction({ applicationId: fx.applicationId }))!;
    const rubricId = setup.criteria!.rubricId;
    expect(setup.saved).toBeNull();
    // A new version is published while the form is being filled.
    await publish([{ label: "Public systems design, renamed" }]);
    actAs(author);
    const card = await give(
      author,
      {
        rubricId,
        comment: OTHER_COMMENT,
        criteria: [
          { key: publicKey, label: "a caller's own label", rating: 4, note: OTHER_NOTE },
          { key: privateKey, label: "x" },
        ],
      },
      null,
    );
    expect(card.rubricId).toBe(rubricId);
    expect(card.criteria).toEqual([
      { key: publicKey, label: "Public systems design", rating: 4, note: OTHER_NOTE },
      { key: privateKey, label: "Private stamina", private: true },
    ]);
    const reopened = (await getScorecardSetupAction({ applicationId: fx.applicationId }))!;
    expect(reopened.criteria!.rubricId).toBe(rubricId);

    // An edit that sends no criteria (MCP, chat, an older client) keeps them.
    const edited = await give(author, { rating: "mixed", comment: OTHER_COMMENT }, reopened.saved!.updatedAt);
    expect(edited.criteria).toEqual(card.criteria);
    expect(edited.rubricId).toBe(rubricId);
    const trace = await db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.workspaceId, fx.workspaceId), eq(auditLogs.action, "scorecard.updated")));
    expect(trace).toMatchObject([{ actorId: author, resourceId: card.id, metadata: null }]);

    // A second window that opened before that edit cannot overwrite it.
    await expect(give(author, { rating: "weak" }, reopened.saved!.updatedAt)).rejects.toMatchObject({
      details: { code: "scorecard_changed" },
    });
    await expect(give(author, { rating: "weak" }, null)).rejects.toMatchObject({ status: 409 });
  });

  it("refuses a version or a key from somewhere else", async () => {
    await expect(give(author, { rubricId: randomUUID(), criteria: [] })).rejects.toMatchObject({ status: 422 });
    const [row] = await db.select().from(scorecards).where(eq(scorecards.authorId, author));
    await expect(
      give(author, { rubricId: row!.rubricId!, criteria: [{ key: "nope", label: "x" }] }),
    ).rejects.toMatchObject({ status: 422 });
  });

  it("drops private assessments for readers without job access, in REST and events", async () => {
    const access = (await resolveActorAccess(fx.workspaceId, outsider))!;
    const rows = await listScorecardsForApi({ workspaceId: fx.workspaceId, viewer: access, cursor: null, limit: 10 });
    expect(JSON.stringify(rows.map((row) => serializeScorecard(row, false)))).not.toContain("Private stamina");
    const events = await db.select().from(domainEventOutbox).where(eq(domainEventOutbox.workspaceId, fx.workspaceId));
    expect(JSON.stringify(events)).not.toContain("Private stamina");
  });

  async function read(userId: string) {
    actAs(userId);
    const access = (await resolveActorAccess(fx.workspaceId, userId))!;
    const profile = (await getCandidateProfile(fx.candidateId))!;
    const outputs: Record<string, unknown> = {
      profile: { scorecards: profile.scorecards, ai: profile.aiEvaluations, activity: profile.activity },
    };
    const known: Record<string, unknown> = {
      candidateId: fx.candidateId,
      applicationId: fx.applicationId,
      applicationIds: [fx.applicationId, second],
      candidateIds: [fx.candidateId],
      jobId: fx.jobId,
    };
    const inputFor = (schema: z.ZodType) => {
      const shape = (z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as { properties?: object }).properties ?? {};
      for (const input of [
        Object.fromEntries(Object.keys(shape).filter((key) => key in known).map((key) => [key, known[key]])),
        Object.fromEntries(Object.keys(shape).map((key) => [key, key in known ? known[key] : null])),
      ]) {
        const parsed = schema.safeParse(input);
        if (parsed.success) return parsed;
      }
      return null;
    };
    for (const tool of MCP_TOOLS.filter((item) => item.annotations.readOnlyHint)) {
      if (evaluateToolAccess(tool, { scopes: [tool.scope], permissions: access.permissions }) !== "ok") continue;
      const input = inputFor(tool.input);
      if (!input) continue;
      outputs[`mcp ${tool.name}`] = await tool
        .run(input.data as never, {
          workspaceId: fx.workspaceId,
          userId,
          clientName: "test",
          requestId: "test",
          appOrigin: "https://ci.example.invalid",
        })
        .catch((error: unknown) => `threw ${String(error)}`);
    }
    const chat = buildReadTools({ workspaceId: fx.workspaceId, userId, permissions: [...access.permissions] }) as unknown as Record<
      string,
      { inputSchema: z.ZodType; execute: (input: unknown, options: unknown) => Promise<unknown> }
    >;
    for (const [name, tool] of Object.entries(chat)) {
      const input = inputFor(tool.inputSchema);
      if (!input) continue;
      outputs[`chat ${name}`] = await tool
        .execute(input.data, { toolCallId: "test", messages: [] })
        .catch((error: unknown) => `threw ${String(error)}`);
    }
    outputs.reviewCard = await loadReviewCard(access, fx.applicationId);
    outputs.board = await getPipelineData(fx.jobId);
    outputs.ranking = await listRankedApplications(access, fx.jobId, { offset: 0, limit: 50 });
    for (const name of ["mcp candidates_compare", "mcp scorecards_list", "mcp candidates_list_scorecards", "chat candidateScorecards"]) {
      expect(outputs[name], `${name} was not exercised`).toBeDefined();
    }
    return { outputs, hidden: profile.hiddenScorecardCount };
  }

  const leaks = (outputs: Record<string, unknown>, needle: string) =>
    Object.entries(outputs)
      .filter(([, value]) => JSON.stringify(value)?.includes(needle))
      .map(([name]) => name);

  // [mode, viewer, sees the other scorecard, sees the automatic score]
  const table = [
    ["standard", "decision maker who owes", true, true],
    ["standard", "decision maker who owes nothing", true, true],
    ["standard", "interviewer who owes", false, false],
    ["strict", "decision maker who owes", false, false],
    ["strict", "decision maker who owes nothing", true, true],
    ["strict", "interviewer who owes", false, false],
    ["off", "interviewer who owes", true, true],
  ] as const;

  it.each(table)("%s mode, %s", async (mode, who, seesCards, seesScore) => {
    await strict(mode === "strict", mode !== "off");
    const userId = {
      "decision maker who owes": owingBoss,
      "decision maker who owes nothing": freeBoss,
      "interviewer who owes": owingPanelist,
    }[who];
    const { outputs, hidden } = await read(userId);
    if (seesCards) {
      expect(leaks(outputs, OTHER_COMMENT).length).toBeGreaterThan(2);
      expect(JSON.stringify(outputs.profile)).toContain(OTHER_NOTE);
      expect(hidden).toBe(0);
    } else {
      expect(leaks(outputs, OTHER_COMMENT)).toEqual([]);
      expect(leaks(outputs, OTHER_NOTE)).toEqual([]);
      expect(leaks(outputs, '"strong":1')).toEqual([]);
      expect(hidden).toBe(1);
    }
    if (seesScore) expect(leaks(outputs, SUMMARY).length).toBeGreaterThan(1);
    else {
      expect(leaks(outputs, SUMMARY)).toEqual([]);
      expect(leaks(outputs, '"score":87')).toEqual([]);
    }
  });

  it("never carries feedback in notifications, emails, timeline or audit", async () => {
    const stored = JSON.stringify(
      await Promise.all(
        [notifications, emailOutbox, activityEvents, auditLogs].map((table) =>
          db.select().from(table).where(eq(table.workspaceId, fx.workspaceId)),
        ),
      ),
    );
    expect(stored).not.toContain(OTHER_COMMENT);
    expect(stored).not.toContain(OTHER_NOTE);
  });

  it("opens to a strict decision maker once their own feedback is in", async () => {
    await strict(true);
    await give(owingBoss, { interviewId });
    const { outputs, hidden } = await read(owingBoss);
    expect(hidden).toBe(0);
    expect(leaks(outputs, OTHER_COMMENT).length).toBeGreaterThan(2);
    expect(leaks(outputs, SUMMARY).length).toBeGreaterThan(1);
    const [request] = await db
      .select({ status: interviewFeedbackRequests.status })
      .from(interviewFeedbackRequests)
      .where(eq(interviewFeedbackRequests.userId, owingBoss));
    expect(request!.status).toBe("submitted");
  });
});
