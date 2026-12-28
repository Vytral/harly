/**
 * A key or an assistant connection is only shown what its scopes cover. One
 * record of each sensitive kind carries a marker; every read in the REST
 * registry and every read tool in the MCP registry then runs with nothing but
 * the scopes it declares, and no marker of another scope may come back. A new
 * operation or tool is run here without being listed, and one that cannot be
 * run fails until it is.
 *
 * What this finds is content. That a filter, a count or an order hints at
 * something is not visible in one answer: the filters that can are listed with
 * the scope they need, and a new filter fails until it is listed.
 */
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { generateApiKey, type ApiScope } from "@harly/api";
import {
  activityEvents,
  aiEvaluations,
  importRuns,
  apiKeys,
  candidateNotes,
  candidateTags,
  db,
  offers,
  poolEntries,
  scorecards,
  tasks,
  workflowDocumentTemplates,
} from "@harly/db";

import { createInterviewFixture, type InterviewFixture } from "@/features/interviews/test-fixture";
import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: () => {},
}));

import { actionStep, linearGraph, publishedWorkflow } from "@/features/automations/explain/testing.fixtures";
import { runAsMcpActor } from "@/lib/mcp/actor";
import { MCP_TOOLS } from "@/lib/mcp/tools";
import type { McpScope } from "@/lib/mcp/types";
import { apiContracts } from "@/server/api/contracts/registry";

const run = randomUUID().slice(0, 8);
const MARK = {
  note: `mark-note-${run}`,
  tag: `mark-tag-${run}`,
  scorecard: `mark-scorecard-${run}`,
  offer: `mark-offer-${run}`,
  salary: "918273",
  privateCriterion: `mark-private-${run}`,
  task: `mark-task-${run}`,
  pool: `mark-pool-${run}`,
  evaluation: `mark-evaluation-${run}`,
};
type Mark = keyof typeof MARK;

/** The scopes under which each marker is an answer and not a leak. */
const REST: Record<Mark, ApiScope[]> = {
  note: ["notes:read"],
  tag: ["tags:read"],
  scorecard: ["scorecards:read"],
  offer: ["offers:read"],
  salary: ["offers:read"],
  privateCriterion: ["jobs:read"],
  task: ["tasks:read"],
  pool: ["pool:read"],
  evaluation: ["scorecards:read"],
};
/** Assistant scopes are coarser: `candidates:read` covers notes, tags, scorecards and the pool. */
const MCP: Record<Mark, McpScope[]> = {
  note: ["candidates:read"],
  tag: ["candidates:read"],
  scorecard: ["candidates:read", "interviews:read"],
  offer: ["offers:read"],
  salary: ["offers:read"],
  privateCriterion: ["jobs:read"],
  task: ["tasks:read"],
  pool: ["candidates:read"],
  evaluation: ["candidates:read"],
};

const found = (value: unknown) => {
  const text = typeof value === "string" ? value : JSON.stringify(value) ?? "";
  return (Object.keys(MARK) as Mark[]).filter((mark) => text.includes(MARK[mark]));
};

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

const routes = import.meta.glob<Record<string, (request: Request, context: unknown) => Promise<Response>>>(
  "../../app/api/v1/**/route.ts",
);

describe.skipIf(!runPipelineIntegration)("nothing is shown past the scopes of a key or connection", () => {
  let fx: InterviewFixture;
  let ids: Record<string, string>;

  beforeAll(async () => {
    vi.stubEnv("BETTER_AUTH_SECRET", process.env.BETTER_AUTH_SECRET ?? "canary-test-secret-long-enough");
    fx = await createInterviewFixture();
    const workspaceId = fx.workspaceId;
    const about = { workspaceId, candidateId: fx.candidateId, applicationId: fx.applicationId, jobId: fx.jobId };
    await db.insert(candidateNotes).values({ workspaceId, candidateId: fx.candidateId, authorId: fx.userId, body: MARK.note });
    await db.insert(candidateTags).values({ workspaceId, candidateId: fx.candidateId, label: MARK.tag });
    await db.insert(scorecards).values({
      workspaceId,
      candidateId: fx.candidateId,
      applicationId: fx.applicationId,
      authorId: fx.userId,
      rating: "mixed",
      comment: MARK.scorecard,
      criteria: [{ key: "c1", label: MARK.privateCriterion, rating: 3, private: true }],
    });
    const [offer] = await db
      .insert(offers)
      .values({ ...about, createdById: fx.userId, title: MARK.offer, salaryAmount: Number(MARK.salary), currency: "EUR" })
      .returning({ id: offers.id });
    await db.insert(activityEvents).values({
      workspaceId,
      actorId: fx.userId,
      entityType: "candidate",
      entityId: fx.candidateId,
      type: "offer.created",
      metadata: { title: MARK.offer },
    });
    const [task] = await db
      .insert(tasks)
      .values({ ...about, ownerId: fx.userId, createdById: fx.userId, title: MARK.task })
      .returning({ id: tasks.id });
    await db.insert(poolEntries).values({ workspaceId, candidateId: fx.candidateId, reason: MARK.pool, addedById: fx.userId });
    await db.insert(aiEvaluations).values({
      workspaceId,
      candidateId: fx.candidateId,
      applicationId: fx.applicationId,
      jobId: fx.jobId,
      provider: "test",
      modelId: "test",
      score: 61,
      recommendation: "maybe",
      summary: MARK.evaluation,
    });
    const [imported] = await db
      .insert(importRuns)
      .values({ workspaceId, source: "csv", status: "completed", createdById: fx.userId, mapping: { jobId: fx.jobId } })
      .returning({ id: importRuns.id });
    const [template] = await db
      .insert(workflowDocumentTemplates)
      .values({
        workspaceId,
        name: "Letter",
        title: "Offer letter",
        body: "<p>{{offer_title}} {{offer_salary}}</p>",
        createdById: fx.userId,
      })
      .returning({ id: workflowDocumentTemplates.id });
    const workflow = await publishedWorkflow(
      workspaceId,
      fx.userId,
      linearGraph("application.hired", [
        actionStep("create_offer", { title: "Offer", salaryAmount: MARK.salary, currency: "EUR" }),
      ]),
    );
    ids = {
      candidateId: fx.candidateId,
      applicationId: fx.applicationId,
      jobId: fx.jobId,
      offerId: offer!.id,
      taskId: task!.id,
      templateId: template!.id,
      workflowId: workflow,
      importId: imported!.id,
    };
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await fx?.cleanup();
  });

  it("over REST", { timeout: 120_000 }, async () => {
    const byResource: Record<string, string> = {
      jobs: ids.jobId!,
      candidates: ids.candidateId!,
      applications: ids.applicationId!,
      offers: ids.offerId!,
      tasks: ids.taskId!,
      automations: ids.workflowId!,
      imports: ids.importId!,
    };
    const leaks: string[] = [];
    const seen = new Set<Mark>();
    for (const contract of apiContracts) {
      if (contract.method !== "GET") continue;
      const scopes = (contract.auth?.scopes ?? []) as ApiScope[];
      const { raw, ...key } = generateApiKey({ type: "secret", environment: "test" });
      await db.insert(apiKeys).values({
        workspaceId: fx.workspaceId,
        name: "canary",
        ...key,
        scopes: [...scopes],
        createdById: fx.userId,
      } as typeof apiKeys.$inferInsert);
      const resource = contract.path.split("/")[3]!;
      const params = Object.fromEntries(
        [...contract.path.matchAll(/\{(\w+)\}/g)].map(([, name]) => [
          name!,
          name === "id" ? (byResource[resource] ?? randomUUID()) : randomUUID(),
        ]),
      );
      const file = `../../app${contract.path.replace(/\{(\w+)\}/g, "[$1]")}/route.ts`;
      expect(routes[file], file).toBeDefined();
      const route = await routes[file]!();
      const url = `https://ci.example.invalid${contract.path.replace(/\{(\w+)\}/g, (_m, name: string) => params[name]!)}`;
      const response = await route.GET!(new Request(url, { headers: { authorization: `Bearer ${raw}` } }), {
        params: Promise.resolve(params),
      });
      for (const mark of found(await response.text())) {
        if (REST[mark].some((scope) => scopes.includes(scope))) seen.add(mark);
        else leaks.push(`${contract.path}: ${mark}`);
      }
    }
    expect(leaks).toEqual([]);
    // The markers are where the operations that may read them look.
    expect([...seen].sort()).toEqual(["evaluation", "note", "offer", "pool", "salary", "scorecard", "tag", "task"]);
  });

  it("over MCP", { timeout: 120_000 }, async () => {
    const inputFor = (schema: z.ZodType) => {
      const json = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as JsonSchema;
      const byName: Record<string, unknown> = { ...ids, query: "Fixture", applicationIds: [ids.applicationId, ids.applicationId] };
      const fill = (field: string, node: JsonSchema): unknown => {
        if (field in byName) return byName[field];
        if (node.anyOf) return fill(field, node.anyOf[0]!);
        if (node.enum) return node.enum[0];
        if (node.pattern?.includes("draft")) return "draft";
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
            .filter(([field]) => required.has(field) || field in ids)
            .map(([field, node]) => [field, fill(field, node)]),
        ),
      );
    };
    const leaks: string[] = [];
    const seen = new Set<Mark>();
    const unexercised: string[] = [];
    for (const tool of MCP_TOOLS.filter((entry) => entry.annotations.readOnlyHint)) {
      const input = inputFor(tool.input);
      if (!input.success) {
        unexercised.push(tool.name);
        continue;
      }
      const output = await runAsMcpActor(
        {
          userId: fx.userId,
          workspaceId: fx.workspaceId,
          grantId: "canary",
          clientId: "canary",
          clientName: "canary",
          requestId: randomUUID(),
          scopes: [tool.scope],
        },
        () =>
          tool.run(input.data as never, {
            workspaceId: fx.workspaceId,
            userId: fx.userId,
            clientName: "canary",
            requestId: randomUUID(),
            appOrigin: "https://ci.example.invalid",
          }),
      ).catch((error: unknown) => `threw ${String(error)}`);
      for (const mark of found(output)) {
        if (MCP[mark].includes(tool.scope)) seen.add(mark);
        else leaks.push(`${tool.name} (${tool.scope}): ${mark}`);
      }
    }
    expect(unexercised).toEqual([]);
    expect(leaks).toEqual([]);
    expect([...seen].sort()).toEqual(expect.arrayContaining(["note", "offer", "salary", "tag", "task"]));
  });

  const assistant = (name: string, input: object, scopes: McpScope[]) =>
    runAsMcpActor(
      {
        userId: fx.userId,
        workspaceId: fx.workspaceId,
        grantId: "canary",
        clientId: "canary",
        clientName: "canary",
        requestId: randomUUID(),
        scopes,
      },
      () => {
        const tool = MCP_TOOLS.find((entry) => entry.name === name)!;
        return tool.run(tool.input.parse(input) as never, {
          workspaceId: fx.workspaceId,
          userId: fx.userId,
          clientName: "canary",
          requestId: randomUUID(),
          appOrigin: "https://ci.example.invalid",
        });
      },
    );

  it("asks a test or a run about a candidate for the scopes of what it shows", { timeout: 120_000 }, async () => {
    const body = { subject: { kind: "candidate", candidateId: ids.candidateId } };
    const dryRun = await routes["../../app/api/v1/automations/[id]/dry-run/route.ts"]!();
    const attempt = async (scopes: ApiScope[]) => {
      const { raw, ...key } = generateApiKey({ type: "secret", environment: "test" });
      await db.insert(apiKeys).values({
        workspaceId: fx.workspaceId,
        name: "canary",
        ...key,
        scopes,
        createdById: fx.userId,
      } as typeof apiKeys.$inferInsert);
      const response = await dryRun.POST!(
        new Request(`https://ci.example.invalid/api/v1/automations/${ids.workflowId}/dry-run`, {
          method: "POST",
          headers: { authorization: `Bearer ${raw}`, "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
        { params: Promise.resolve({ id: ids.workflowId }) },
      );
      return { status: response.status, text: await response.text() };
    };
    const base: ApiScope[] = ["automations:read", "candidates:read", "tags:read", "scorecards:read"];
    for (const missing of base.slice(1)) {
      expect((await attempt(base.filter((scope) => scope !== missing))).status, missing).toBe(403);
    }
    const without = await attempt(base);
    expect([without.status, without.text.includes(MARK.salary)]).toEqual([200, false]);

    const explain = { workflowId: ids.workflowId, candidateId: ids.candidateId };
    await expect(assistant("automations_explain", explain, ["automations:read"])).rejects.toMatchObject({ code: "forbidden" });
    await expect(assistant("automations_dry_run", explain, ["automations:read"])).rejects.toMatchObject({ code: "forbidden" });
    const tested = await assistant("automations_dry_run", explain, ["automations:read", "candidates:read"]);
    expect(JSON.stringify(tested)).not.toContain(MARK.salary);
  });

  it("keeps a filter or a file to its scopes on an assistant connection", { timeout: 120_000 }, async () => {
    // Assistants have no scope of their own for the pool, notes or tags.
    const pooled = await assistant("candidates_search", { inPool: true }, ["candidates:read"]);
    expect(pooled).toMatchObject({ total: 1 });
    const deep = await assistant("workspace_search", { query: MARK.note, deep: true }, ["candidates:read"]);
    expect(deep).toMatchObject({ groups: { candidates: [{ matchedIn: ["note"] }] } });
    for (const filter of [{ stalled: true }, { followUp: "none" }]) {
      await expect(assistant("candidates_search", filter, ["candidates:read"])).rejects.toMatchObject({ code: "forbidden" });
    }
    const letter = { templateId: ids.templateId, applicationId: ids.applicationId };
    for (const name of ["documents_preview_generated", "documents_generate_from_template"]) {
      await expect(assistant(name, letter, ["documents:read", "documents:write"])).rejects.toMatchObject({ code: "forbidden" });
    }
    const preview = await assistant("documents_preview_generated", letter, ["documents:read", "offers:read"]);
    expect(JSON.stringify(preview)).toContain(MARK.offer);
  });

  /** Every filter of the candidate list, with what a key needs beyond `candidates:read`. */
  const FILTERS: Record<string, [string, ApiScope[]]> = {
    limit: ["1", []],
    cursor: ["", []],
    email: ["a@example.test", []],
    q: ["a", []],
    updatedSince: ["2020-01-01T00:00:00Z", []],
    tag: ["a", ["tags:read"]],
    tagMode: ["all", ["tags:read"]],
    job: ["00000000-0000-4000-8000-000000000000", ["applications:read"]],
    dept: ["a", ["applications:read"]],
    role: ["a", ["applications:read"]],
    stageKind: ["applied", ["applications:read"]],
    stage: ["a", ["applications:read"]],
    status: ["active", ["applications:read"]],
    owner: ["me", ["applications:read"]],
    source: ["a", ["applications:read"]],
    reason: ["a", ["applications:read"]],
    appliedFrom: ["2020-01-01", ["applications:read"]],
    appliedTo: ["2020-01-01", ["applications:read"]],
    stageDaysOver: ["1", ["applications:read"]],
    mine: ["true", ["applications:read"]],
    stalled: ["true", ["applications:read", "tasks:read"]],
    followUp: ["due", ["applications:read", "tasks:read"]],
    inPool: ["true", ["pool:read"]],
    skill: ["a", []],
    contactedBefore: ["2020-01-01", []],
    referred: ["true", []],
    sort: ["oldest", ["applications:read"]],
    search: ["a", ["applications:read", "notes:read", "tags:read"]],
  };

  it("asks for the scope of what each candidate filter would tell", { timeout: 120_000 }, async () => {
    const contract = apiContracts.find((entry) => entry.operationId === "listCandidates")!;
    expect(Object.keys(contract.parameters!.query!.shape).sort()).toEqual(Object.keys(FILTERS).sort());
    const route = await routes["../../app/api/v1/candidates/route.ts"]!();
    const status = async (name: string, value: string, scopes: ApiScope[]) => {
      const { raw, ...key } = generateApiKey({ type: "secret", environment: "test" });
      await db.insert(apiKeys).values({
        workspaceId: fx.workspaceId,
        name: "canary",
        ...key,
        scopes,
        createdById: fx.userId,
      } as typeof apiKeys.$inferInsert);
      const url = `https://ci.example.invalid/api/v1/candidates?${name}=${encodeURIComponent(value)}${name === "tagMode" ? "&tag=a" : ""}`;
      return (await route.GET!(new Request(url, { headers: { authorization: `Bearer ${raw}` } }), {})).status;
    };
    for (const [name, [value, needed]] of Object.entries(FILTERS)) {
      if (!value) continue;
      expect(await status(name, value, ["candidates:read", ...needed]), name).toBe(200);
      for (const missing of needed) {
        const without = needed.filter((scope) => scope !== missing);
        expect(await status(name, value, ["candidates:read", ...without]), `${name} without ${missing}`).toBe(403);
      }
    }
  });
});
