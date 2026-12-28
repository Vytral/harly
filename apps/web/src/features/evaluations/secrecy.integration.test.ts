import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { z } from "zod";

import { generateApiKey } from "@harly/api";
import {
  activityEvents,
  aiEvaluations,
  apiKeys,
  auditLogs,
  customRoles,
  db,
  domainEventOutbox,
  emailOutbox,
  jobs,
  mailMessages,
  member,
  notifications,
  organization,
  user,
  webhookDeliveries,
  webhookEndpoints,
  workspaceSettings,
} from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";
import { createCanary, expectNoCanary } from "@/test-support/secrecy-canary";

/**
 * A model that repeats a private criterion in every free-text field, then every
 * surface that could show it to a candidate, an outsider, or a member who may
 * not read the criteria. Which files can carry it at all is checked by
 * `secrecy-surfaces.test.ts`.
 */
const ctx = vi.hoisted(() => ({ workspaceId: "", userId: "", roleKey: "owner" }));
const ai = vi.hoisted(() => ({ generateText: vi.fn(), draftInputs: [] as unknown[] }));
const logs = vi.hoisted(() => ({ lines: [] as unknown[][] }));

vi.mock("@/lib/logger", () => {
  const logger: Record<string, unknown> = {};
  for (const level of ["fatal", "error", "warn", "info", "debug", "trace"]) {
    logger[level] = (...args: unknown[]) => void logs.lines.push(args);
  }
  logger.child = () => logger;
  return { getServerLogger: () => logger, createLogger: () => logger, LOG_REDACT_PATHS: [] };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined }),
}));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
vi.mock("@/server/webhooks/dispatch", () => ({ dispatchDueWebhooks: vi.fn(async () => undefined) }));
vi.mock("@/lib/ai/config", () => ({
  getWorkspaceAiConfig: vi.fn(async () => ({
    provider: "openai",
    modelId: "fake",
    apiKey: "test",
    resumeAnonymization: false,
  })),
  getWorkspaceAiStatus: vi.fn(async () => ({ resumeAnonymization: false })),
}));
vi.mock("@/lib/ai/registry", () => ({ getModel: () => ({ fake: true }) }));
vi.mock("@/lib/ai/usage", () => ({ recordAiUsage: vi.fn() }));
vi.mock("@/lib/ai/surfaces/draft-email", () => ({
  draftEmailWithAI: vi.fn(async (_config: unknown, input: unknown) => {
    ai.draftInputs.push(input);
    return { subject: "Subject", body: "Body" };
  }),
}));
vi.mock("ai", async (original) => ({
  ...(await original<typeof import("ai")>()),
  generateText: ai.generateText,
}));
vi.mock("@/features/workspaces/context", () => {
  const context = async () => ({
    organization: { id: ctx.workspaceId, name: "Secrecy", slug: "secrecy" },
    user: { id: ctx.userId, email: `${ctx.userId}@example.test`, name: ctx.userId, image: null },
    membership: { id: "member", role: ctx.roleKey },
    role: ctx.roleKey,
    roleKey: ctx.roleKey,
    session: {},
  });
  return { getWorkspaceContext: vi.fn(context), getWorkspaceContextOrNull: vi.fn(context) };
});

import { loadConditionContext } from "@/features/automations/conditions";
import { generateEmailDraftAction } from "@/features/candidates/actions";
import { getCandidateProfile } from "@/features/candidates/data";
import { jobPostingJsonLd } from "@/features/career-page/seo";
import { readJobFeed } from "@/features/job-feed/feed";
import { getPublicJobDetail } from "@/features/jobs/data";
import { getPipelineData } from "@/features/pipeline/data";
import { listRankedApplications } from "@/features/pipeline/ranking";
import * as candidateExport from "@/features/privacy/candidate-export";
import { loadReviewCard } from "@/features/review-session/card";
import { resolveActorAccess } from "@/features/workspaces/actor-access";
import { PERMISSIONS } from "@/features/workspaces/permissions";
import { buildReadTools } from "@/lib/ai/agent/tools";
import { MCP_TOOLS } from "@/lib/mcp/tools";
import { evaluateToolAccess } from "@/lib/mcp/server/policy";

import { getCriteria, publishDraft, saveDraft } from "./criteria";
import { evaluateApplication } from "./evaluate";
import { getPublishedRubric } from "./service";

const APP = path.resolve(__dirname, "../../app");

type JsonSchema = {
  type?: string | string[];
  format?: string;
  pattern?: string;
  enum?: unknown[];
  anyOf?: JsonSchema[];
  minimum?: number;
  properties?: Record<string, JsonSchema>;
  required?: string[];
};

function routeFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const child = path.join(dir, entry.name);
    return entry.isDirectory() ? routeFiles(child) : entry.name === "route.ts" ? [child] : [];
  });
}

/** The XML job feed is public once a workspace turns it on. */
async function publishedFeed(workspaceId: string, slug: string) {
  await db
    .insert(workspaceSettings)
    .values({ organizationId: workspaceId, jobFeedEnabled: true })
    .onConflictDoUpdate({ target: workspaceSettings.organizationId, set: { jobFeedEnabled: true } });
  const feed = await readJobFeed(slug);
  expect(feed).toContain("<job>");
  return feed;
}

describe.skipIf(!runPipelineIntegration)("private criteria never reach outward surfaces", () => {
  let fx: PipelineFixture;
  const tag = randomUUID().slice(0, 8);
  const reader = `reader-${tag}`;
  const label = createCanary("label");
  const guidance = createCanary("guidance");
  const canaries = [label, guidance];
  const ids = { jobId: "", applicationId: "", candidateId: "" };
  let secondApplicationId = "";
  let jobSlug = "";
  let workspaceSlug = "";
  let readerPermissions: (typeof PERMISSIONS)[number][] = [];

  const actAs = (userId: string, roleKey: string) => Object.assign(ctx, { userId, roleKey });
  const search = (surfaces: Record<string, unknown>) => expectNoCanary(surfaces, canaries);

  beforeAll(async () => {
    fx = await createPipelineFixture();
    ctx.workspaceId = fx.workspaceId;
    actAs(fx.userId, "owner");
    // Everything a member can hold except reading jobs, and so their criteria.
    readerPermissions = PERMISSIONS.filter((p) => p !== "jobs:view" && p !== "jobs:edit");
    await db.insert(user).values({
      id: reader,
      name: reader,
      email: `${reader}@example.test`,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    for (const [userId, role] of [
      [fx.userId, "owner"],
      [reader, reader],
    ] as const) {
      await db.insert(member).values({
        id: `member-${userId}`,
        organizationId: fx.workspaceId,
        userId,
        role,
        createdAt: new Date(),
      });
    }
    await db.insert(customRoles).values({
      workspaceId: fx.workspaceId,
      key: reader,
      name: "Reader",
      permissions: readerPermissions,
    });
    await db.insert(workspaceSettings).values({ organizationId: fx.workspaceId }).onConflictDoNothing();
    await db.insert(webhookEndpoints).values({
      workspaceId: fx.workspaceId,
      url: "https://hooks.example.test/all",
      secretCiphertext: "x",
      secretIv: "x",
      secretTag: "x",
      events: ["evaluation.completed", "criteria.published"],
      enabled: true,
    } as typeof webhookEndpoints.$inferInsert);

    ids.jobId = fx.jobId;
    const draft = await saveDraft(
      fx.jobId,
      [
        {
          label,
          type: "skill",
          importance: "required",
          weight: 50,
          aliases: [`${label}-alias`],
          isPrivate: true,
          description: guidance,
        },
      ],
      null,
      { publishCriteria: true },
    );
    await publishDraft(fx.jobId, { expectedUpdatedAt: draft.updatedAt });
    const key = (await getPublishedRubric(fx.workspaceId, fx.jobId))!.criteria[0]!.key;

    const echo = `The team privately wants ${label}: ${guidance}`;
    // It can only repeat what it was given: prompts without the criteria get nothing.
    ai.generateText.mockImplementation(async (call: unknown) => ({
      output: JSON.stringify(call).includes(label)
        ? {
            verdicts: [{ key, status: "met", quote: echo, confidence: "high", missing: echo }],
            summary: echo,
            strengths: [echo],
            gaps: [echo],
          }
        : {},
      usage: { inputTokens: 1, outputTokens: 1 },
    }));
    const stageId = fx.stages.applied!.id;
    // One judged by the echoing model, one by the rules, which name labels too.
    const first = await fx.addApplication({ stageId });
    const second = await fx.addApplication({ stageId });
    Object.assign(ids, first);
    secondApplicationId = second.applicationId;
    await evaluateApplication({
      workspaceId: fx.workspaceId,
      applicationId: first.applicationId,
      actor: null,
      trigger: "workflow",
    });
    await evaluateApplication({
      workspaceId: fx.workspaceId,
      applicationId: second.applicationId,
      actor: null,
      trigger: "workflow",
      engine: "rules",
    });
    const [job] = await db.select().from(jobs).where(eq(jobs.id, fx.jobId));
    const [workspace] = await db.select().from(organization).where(eq(organization.id, fx.workspaceId));
    jobSlug = job!.slug;
    workspaceSlug = workspace!.slug;
  });
  afterAll(async () => {
    await fx?.cleanup();
    await db.delete(user).where(eq(user.id, reader));
  });

  it("has something to find, and shows it to the hiring team", async () => {
    actAs(fx.userId, "owner");
    const [stored] = await db.select().from(aiEvaluations).where(eq(aiEvaluations.applicationId, ids.applicationId));
    expect(stored).toMatchObject({ source: "ai" });
    expect(stored!.summary).toContain(guidance);
    const profile = await getCandidateProfile(ids.candidateId);
    expect(JSON.stringify(profile!.aiEvaluations)).toContain(guidance);
    expect(JSON.stringify(await getCriteria(ids.jobId))).toContain(label);
  });

  it("every email draft type and every automation field", async () => {
    actAs(fx.userId, "owner");
    for (const type of ["screening", "interview_invite", "rejection", "offer", "followup"] as const) {
      expect(await generateEmailDraftAction({ ...ids, type })).toMatchObject({ ok: true });
    }
    expect(ai.draftInputs).toHaveLength(5);
    const context = await loadConditionContext({ workspaceId: fx.workspaceId, ...ids, trigger: {} });
    expect(context.ai).toMatchObject({ summary: "", strengths: [], gaps: [], evidenceCoverage: expect.any(Number) });
    search({ emailDrafts: ai.draftInputs, automationFields: context.ai });
  });

  it("the candidate's export keeps labels and results, never model text or guidance", async () => {
    const data = await candidateExport.buildCandidateDataExport({
      workspaceId: fx.workspaceId,
      candidateId: ids.candidateId,
    });
    expect(data!.aiEvaluations).toMatchObject([{ criteria: [{ label }] }]);
    expectNoCanary({ json: data, csv: candidateExport.candidateExportCsv(data!) }, [guidance]);
    // Labels appear only as a criterion's name (decision 12a).
    expectNoCanary(
      { jsonWithoutCriterionNames: JSON.stringify(data, (field, value) => (field === "label" ? undefined : value)) },
      canaries,
    );
  });

  it("the career page, structured data and every REST and public route", { timeout: 60_000 }, async () => {
    actAs(reader, reader);
    const [job] = await db.select().from(jobs).where(eq(jobs.id, ids.jobId));
    const keyFor = async (createdById: string, type: "secret" | "publishable", without?: string) => {
      const { raw, ...key } = generateApiKey({ type, environment: "test" });
      const { API_SCOPES, PUBLISHABLE_SCOPES } = await import("@harly/api");
      await db.insert(apiKeys).values({
        workspaceId: fx.workspaceId,
        name: type,
        ...key,
        scopes: [...(type === "secret" ? API_SCOPES : PUBLISHABLE_SCOPES)].filter((scope) => scope !== without),
        createdById,
      } as typeof apiKeys.$inferInsert);
      return raw;
    };
    const callers = {
      reader: await keyFor(reader, "secret"),
      publishable: await keyFor(fx.userId, "publishable"),
      // An integration of the owner's: its payloads leave Harly.
      owner: await keyFor(fx.userId, "secret"),
      // The same without the scope that reads criteria.
      ownerWithoutJobs: await keyFor(fx.userId, "secret", "jobs:read"),
    };
    const params: Record<string, Record<string, string>> = {
      jobs: { id: ids.jobId, slug: jobSlug },
      candidates: { id: ids.candidateId, candidateId: ids.candidateId },
      applications: { id: ids.applicationId, applicationId: ids.applicationId },
    };
    const responses: Record<string, string> = {};
    let ok = 0;
    const files = ["api/v1", "api/public", "api/reports", "api/security", "api/portal"].flatMap((dir) =>
      routeFiles(path.join(APP, dir)),
    );
    expect(files.length).toBeGreaterThan(60);
    for (const file of files) {
      const route = (await import(/* @vite-ignore */ file)) as {
        GET?: (request: Request, context: unknown) => Promise<Response>;
      };
      if (!route.GET) continue;
      const name = path.relative(APP, path.dirname(file));
      const segments = name.split(path.sep);
      const values = segments.reduce<Record<string, string>>((all, part) => ({ ...all, ...params[part] }), {});
      const url = `https://ci.example.invalid/${name.replace(/\[(\w+)\]/g, (_m, key) => values[key] ?? randomUUID())}?workspace=${workspaceSlug}`;
      for (const [caller, raw] of Object.entries(callers)) {
        // The owner's key may read the criteria where that is what it asks for.
        // An application's evaluation shows them too, to a key that asks with `jobs:read`.
        if (caller === "owner" && (name.includes("criteria") || name.endsWith("/evaluation"))) continue;
        const context = {
          params: Promise.resolve(
            Object.fromEntries(
              [...name.matchAll(/\[(?:\.\.\.)?(\w+)\]/g)].map((m) => [m[1]!, values[m[1]!] ?? randomUUID()]),
            ),
          ),
        };
        try {
          const response = await route.GET(new Request(url, { headers: { authorization: `Bearer ${raw}` } }), context);
          if (response.status === 200) ok += 1;
          responses[`${caller} ${name}`] = `${response.status} ${await response.text()}`;
        } catch (error) {
          responses[`${caller} ${name}`] = `threw ${String(error)}`;
        }
      }
    }
    expect(ok).toBeGreaterThan(30);
    search({
      ...responses,
      careerPage: await getPublicJobDetail({ jobSlug, workspaceSlug }),
      structuredData: jobPostingJsonLd(
        { name: "Secrecy", slug: workspaceSlug } as never,
        job!,
        `https://ci.example.invalid/jobs/${jobSlug}`,
      ),
      sitemap: JSON.stringify(await (await import("@/app/sitemap")).default()),
      jobFeed: await publishedFeed(fx.workspaceId, workspaceSlug),
    });
  });

  it("every MCP and chat read tool, and the board, for a member without job access", { timeout: 60_000 }, async () => {
    actAs(reader, reader);
    const access = (await resolveActorAccess(fx.workspaceId, reader))!;
    const byName: Record<string, unknown> = {
      ...ids,
      applicationIds: [ids.applicationId, secondApplicationId],
      candidateIds: [ids.candidateId],
      query: "Fixture",
      name: "Fixture",
    };
    // Fill whatever each tool requires from its own input schema.
    const inputFor = (schema: z.ZodType) => {
      const json = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as JsonSchema;
      const fill = (field: string, node: JsonSchema): unknown => {
        if (field in byName) return byName[field];
        if (node.anyOf) {
          return node.anyOf.some((option) => option.type === "null") ? null : fill(field, node.anyOf[0]!);
        }
        if (node.enum) return node.enum[0];
        // One side of an automation comparison.
        if (node.pattern?.includes("draft")) return "draft";
        if (Array.isArray(node.type)) return node.type.includes("null") ? null : fill(field, { ...node, type: node.type[0] });
        if (node.type === "boolean") return false;
        if (node.type === "integer" || node.type === "number") return node.minimum ?? 1;
        if (node.type === "array") return [];
        if (node.type === "object") return {};
        return node.format === "uuid" || /Id$/.test(field) ? ids.applicationId : "Fixture";
      };
      const required = new Set(json.required ?? []);
      return schema.safeParse(
        Object.fromEntries(
          Object.entries(json.properties ?? {})
            .filter(([field]) => required.has(field) || field in byName)
            .map(([field, node]) => [field, fill(field, node)]),
        ),
      );
    };
    const outputs: Record<string, unknown> = {};
    const unexercised: string[] = [];
    const mcp = MCP_TOOLS.filter((tool) => tool.annotations.readOnlyHint || tool.name === "candidates_score");
    for (const tool of mcp) {
      const allowed = evaluateToolAccess(tool, { scopes: [tool.scope], permissions: access.permissions }) === "ok";
      if (!allowed) continue;
      const input = inputFor(tool.input);
      if (!input.success) {
        unexercised.push(tool.name);
        continue;
      }
      try {
        outputs[`mcp ${tool.name}`] = await tool.run(input.data as never, {
          workspaceId: fx.workspaceId,
          userId: reader,
          clientName: "test",
          requestId: "test",
          appOrigin: "https://ci.example.invalid",
        });
      } catch (error) {
        outputs[`mcp ${tool.name}`] = `threw ${String(error)}`;
      }
    }
    const chat = buildReadTools({ workspaceId: fx.workspaceId, userId: reader, permissions: [...access.permissions] }) as unknown as Record<
      string,
      { inputSchema: z.ZodType; execute: (input: unknown, options: unknown) => Promise<unknown> }
    >;
    for (const [name, tool] of Object.entries(chat)) {
      const input = inputFor(tool.inputSchema);
      if (!input.success) {
        unexercised.push(name);
        continue;
      }
      try {
        outputs[`chat ${name}`] = await tool.execute(input.data, { toolCallId: "test", messages: [] });
      } catch (error) {
        outputs[`chat ${name}`] = `threw ${String(error)}`;
      }
    }
    // These ask for something other than a candidate, application or job. A new
    // tool that lands here must be read for evaluation text before being listed.
    expect(unexercised.sort()).toEqual([
      // Automation authoring: they take a proposed graph, not candidate data.
      "prepareAutomationPatch",
      "prepareAutomationPlan",
      "prepareAutomationRepair",
      "rebaseAutomationPatch",
    ]);
    for (const name of ["mcp candidates_get_evaluation", "mcp candidates_compare", "chat getCandidateScore", "chat compareCandidates"]) {
      expect(JSON.stringify(outputs[name]), name).toContain("evidenceCoverage");
    }
    const card = await loadReviewCard(access, ids.applicationId);
    expect(card!.evaluation).toMatchObject({ evidenceCoverage: expect.any(Number) });
    const board = await getPipelineData(ids.jobId);
    expect(board).toMatchObject({ kind: "ready", total: expect.any(Number) });
    expect(board.kind === "ready" && board.applications.length).toBeGreaterThan(0);
    const ranking = await listRankedApplications(access, ids.jobId, { offset: 0, limit: 50 });
    expect(ranking.length).toBeGreaterThan(0);
    search({ ...outputs, reviewCard: card, board, ranking });
  });

  it("webhooks, events, notifications, emails, timeline, audit and logs", async () => {
    const all = async (rows: PromiseLike<unknown[]>) => JSON.stringify(await rows);
    const deliveries = await db.select().from(webhookDeliveries).where(eq(webhookDeliveries.workspaceId, fx.workspaceId));
    expect(deliveries.length).toBeGreaterThan(1);
    search({
      webhooks: deliveries,
      domainEvents: await all(db.select().from(domainEventOutbox).where(eq(domainEventOutbox.workspaceId, fx.workspaceId))),
      notifications: await all(db.select().from(notifications).where(eq(notifications.workspaceId, fx.workspaceId))),
      emailOutbox: await all(db.select().from(emailOutbox).where(eq(emailOutbox.workspaceId, fx.workspaceId))),
      mail: await all(db.select().from(mailMessages).where(eq(mailMessages.workspaceId, fx.workspaceId))),
      timeline: await all(db.select().from(activityEvents).where(eq(activityEvents.workspaceId, fx.workspaceId))),
      audit: await all(db.select().from(auditLogs).where(eq(auditLogs.workspaceId, fx.workspaceId))),
      logs: JSON.stringify(logs.lines) || "[]",
    });
  });
});
