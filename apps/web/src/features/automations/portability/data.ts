import "server-only";

import { and, count, desc, eq, isNull } from "drizzle-orm";

import { ApiError } from "@harly/api";
import {
  db,
  workflowDefinitions,
  workflowDefinitionVersions,
  workflowWebhookEndpoints,
} from "@harly/db";

import { privateTextMatcher } from "@/features/evaluations/private-text";
import { actorHasPermission, type WorkspaceSearchActor } from "@/features/search/scope";
import { getTranslations } from "@/i18n/server";
import { logAuditEvent } from "@/lib/audit-log";
import { seesOfferTerms, seesPrivateCriteria } from "@/features/workspaces/connection-view";

import { assertAutomationsManage } from "../activity/access";
import { createWorkflow, getWorkflow } from "../data";
import { graphToLegacy, legacyToGraph } from "../definition/legacy-adapter";
import { emptyLayout, parseGraph, type EditorLayout, type WorkflowGraphV2 } from "../definition/schema-v2";
import type { Action, Conditions, Trigger, WorkflowDefinitionInput } from "../schema";
import { diffVersionsOf, type DiffSide } from "./diff";
import type { Directory, Entry } from "./directory";
import { FORMAT, FORMAT_VERSION, ImportError, MAX_FILE_BYTES, parseAutomationFile } from "./format";
import { isUnmatched, unmatched, UNMATCHED } from "./incomplete";
import { loadDirectory } from "./load";
import { cleanName, scrubBody, scrubHeaders, scrubText, scrubUrl } from "./scrub";
import { ForeignReferenceError, fromPortable, previewRefs, resolveChoices, toPortable, UnsafeUrlError } from "./transform";
import type {
  AutomationFile,
  AutomationLimits,
  ExportResult,
  ImportPreview,
  Mapping,
  VersionDiff,
  VersionSide,
  VersionSummary,
} from "./types";
import { walkGraph } from "./walk";

const LIMIT_KEYS = [
  "maxRunsPerMinute",
  "maxExternalActionsPerMinute",
  "circuitBreakerThreshold",
  "circuitBreakerCooldownSeconds",
] as const;

const limitsOf = (row: AutomationLimits): AutomationLimits =>
  Object.fromEntries(LIMIT_KEYS.map((key) => [key, row[key]])) as AutomationLimits;

async function audit(
  actor: WorkspaceSearchActor,
  action: "duplicated" | "exported" | "imported",
  workflowId: string,
  metadata: Record<string, unknown>,
) {
  await logAuditEvent({
    workspaceId: actor.workspaceId,
    actorId: actor.userId,
    action: `automation.${action}`,
    resourceType: "workflow",
    resourceId: workflowId,
    metadata,
  });
}

/** True for text that repeats a private criterion the actor may not read. */
async function hiddenText(actor: WorkspaceSearchActor): Promise<((text: string) => boolean) | undefined> {
  if (seesPrivateCriteria(actor.permissions)) return undefined;
  const repeats = await privateTextMatcher(actor.workspaceId, null);
  return (text) => repeats(text);
}

function create(
  actor: WorkspaceSearchActor,
  input: {
    name: string;
    description?: string | null;
    graph: WorkflowGraphV2;
    layout?: EditorLayout;
    limits?: Partial<AutomationLimits>;
  },
) {
  const recipe = graphToLegacy(input.graph);
  return createWorkflow({
    workspaceId: actor.workspaceId,
    createdById: actor.userId,
    graph: input.graph,
    layout: input.layout,
    values: {
      name: input.name,
      description: input.description ?? undefined,
      enabled: false,
      ...recipe,
      ...input.limits,
    } as WorkflowDefinitionInput,
  });
}

/**
 * A draft copy in the same workspace: never switched on, with no versions, runs
 * or webhook endpoints of its own.
 */
export async function duplicateWorkflow(actor: WorkspaceSearchActor, id: string) {
  assertAutomationsManage(actor);
  const source = await getWorkflow({ workspaceId: actor.workspaceId, id });
  const t = await getTranslations("server.automations.portability");
  const [endpoints] = await db
    .select({ total: count() })
    .from(workflowWebhookEndpoints)
    .where(
      and(eq(workflowWebhookEndpoints.workspaceId, actor.workspaceId), eq(workflowWebhookEndpoints.workflowId, id)),
    );
  const suffix = t("copySuffix");
  const copy = await create(actor, {
    name: `${source.name.slice(0, 119 - suffix.length)} ${suffix}`,
    description: source.description,
    graph: source.graph,
    layout: source.layout,
    limits: limitsOf(source),
  });
  await audit(actor, "duplicated", copy.id, { sourceId: id });
  return { id: copy.id, name: copy.name, webhookEndpoints: endpoints?.total ?? 0 };
}

async function loadVersion(actor: WorkspaceSearchActor, workflowId: string, version: number) {
  const [row] = await db
    .select()
    .from(workflowDefinitionVersions)
    .where(
      and(
        eq(workflowDefinitionVersions.workspaceId, actor.workspaceId),
        eq(workflowDefinitionVersions.workflowId, workflowId),
        eq(workflowDefinitionVersions.version, version),
      ),
    )
    .limit(1);
  if (!row) {
    const t = await getTranslations("server.automations.definitionService");
    throw ApiError.notFound(t("versionNotFound"));
  }
  const graph = row.graph
    ? parseGraph(row.graph)
    : legacyToGraph({
        trigger: row.trigger as Trigger,
        conditions: row.conditions as Conditions,
        actions: row.actions as Action[],
      });
  return {
    name: row.name,
    description: row.description,
    graph,
    layout: (row.layoutSnapshot as EditorLayout | null) ?? emptyLayout(),
    limits: limitsOf(row),
  };
}

/** The draft, what is live or one stored version of a workflow the actor can reach. */
async function loadSide(actor: WorkspaceSearchActor, workflowId: string, side: VersionSide) {
  const current = await getWorkflow({ workspaceId: actor.workspaceId, id: workflowId });
  if (side === "draft") {
    return {
      name: current.name,
      description: current.description,
      graph: current.graph,
      layout: current.layout,
      limits: limitsOf(current),
    };
  }
  if (side !== "published") return loadVersion(actor, workflowId, side);
  const [live] = current.publishedVersionId
    ? await db
        .select({ version: workflowDefinitionVersions.version })
        .from(workflowDefinitionVersions)
        .where(
          and(
            eq(workflowDefinitionVersions.workspaceId, actor.workspaceId),
            eq(workflowDefinitionVersions.id, current.publishedVersionId),
          ),
        )
        .limit(1)
    : [];
  if (!live) {
    const t = await getTranslations("server.automations.definitionService");
    throw ApiError.notFound(t("versionNotFound"));
  }
  return loadVersion(actor, workflowId, live.version);
}

const fileName = (name: string) =>
  `${
    name
      .normalize("NFKD")
      .replace(/[^\p{L}\p{N}]+/gu, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60)
      .toLowerCase() || "automation"
  }.harly-automation.json`;

/** The automation as a file another workspace can import. */
export async function exportWorkflow(
  actor: WorkspaceSearchActor,
  id: string,
  side: VersionSide = "draft",
): Promise<ExportResult> {
  assertAutomationsManage(actor);
  const source = await loadSide(actor, id, side);
  const [directory, hidden] = await Promise.all([loadDirectory(actor), hiddenText(actor)]);
  const portable = toPortable(source.graph, directory, {
    offers: seesOfferTerms(actor.permissions),
    hidden,
  });
  const prose = (text: string) => (hidden?.(text) ? unmatched("privateText") : scrubText(text));
  const ids = new Set(portable.graph.nodes.map((node) => node.id));
  const requires = new Map<string, AutomationFile["requires"][number]>();
  for (const node of portable.graph.nodes) {
    if (node.type === "trigger") requires.set(node.event, { kind: "trigger", id: node.event, version: 1 });
    if (node.type === "action") {
      requires.set(node.actionType, { kind: "action", id: node.actionType, version: node.toolVersion });
    }
  }
  const name = cleanName(prose(source.name)).slice(0, 120) || "automation";
  const file: AutomationFile = {
    format: FORMAT,
    formatVersion: FORMAT_VERSION,
    harlyVersion: process.env.HARLY_VERSION ?? process.env.NEXT_PUBLIC_HARLY_VERSION ?? "unknown",
    name,
    ...(source.description ? { description: prose(source.description).slice(0, 2000) } : {}),
    graph: portable.graph,
    layout: {
      positions: Object.fromEntries(Object.entries(source.layout.positions).filter(([key]) => ids.has(key))),
      collapsedNodeIds: source.layout.collapsedNodeIds.filter((key) => ids.has(key)),
    },
    limits: source.limits,
    requires: [...requires.values()],
    refs: portable.refs,
  };
  const content = `${JSON.stringify(file, null, 2)}\n`;
  if (new TextEncoder().encode(content).byteLength > MAX_FILE_BYTES) {
    const t = await getTranslations("server.automations.portability");
    throw ApiError.unprocessable(t("exportTooLarge"));
  }
  await audit(actor, "exported", id, {
    version: String(side),
    withheldSteps: portable.withheldStepIds.length,
  });
  return { fileName: fileName(name), content, withheldStepIds: portable.withheldStepIds };
}

/** Turns what went wrong with a file into words for the person who chose it. */
async function reading<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    const failure =
      error instanceof ImportError
        ? error
        : error instanceof ForeignReferenceError
          ? new ImportError("foreignReference")
          : error instanceof UnsafeUrlError
            ? new ImportError("unsafeUrl")
            : null;
    if (!failure) throw error;
    const t = await getTranslations("server.automations.portability.problems");
    throw ApiError.unprocessable(t(failure.problem, { detail: failure.detail }), { problem: failure.problem });
  }
}

/** Each `$ref` shown as the name the file gives it. Only for reading. */
function readable(file: AutomationFile): WorkflowGraphV2 {
  const names = new Map(file.refs.map((ref) => [ref.ref, ref.label ?? ref.role ?? unmatched(ref.resource)]));
  const replace = (value: unknown): unknown => {
    if (typeof value === "string") return names.get(value) ?? value;
    if (Array.isArray(value)) return value.map(replace);
    return value;
  };
  return walkGraph(file.graph, (value) => replace(value));
}

function destinations(graph: WorkflowGraphV2): string[] {
  return graph.nodes.flatMap((node) =>
    node.type === "action" && node.actionType === "http_request" && node.input.url?.kind === "literal"
      ? [String(node.input.url.value)]
      : [],
  );
}

/** What importing a file would create. Writes nothing. */
export async function previewImport(actor: WorkspaceSearchActor, content: string): Promise<ImportPreview> {
  assertAutomationsManage(actor);
  return reading(async () => {
    const file = parseAutomationFile(content);
    const directory = await loadDirectory(actor);
    // Refuses a ref field that holds anything but the file's own description.
    const imported = fromPortable(file.graph, file.refs, new Map());
    const steps = readable(file);
    return {
      name: file.name,
      description: file.description ?? null,
      steps: steps.nodes,
      refs: previewRefs(file.graph, file.refs, directory),
      incompleteStepIds: file.graph.nodes
        .filter((node) => JSON.stringify(node).includes(UNMATCHED))
        .map((node) => node.id),
      destinations: destinations(imported),
      limits: file.limits ?? {},
    };
  });
}

/** Creates a draft from a file. Nothing is published and nothing runs. */
export async function importWorkflow(actor: WorkspaceSearchActor, content: string, mapping: Mapping = {}) {
  assertAutomationsManage(actor);
  const { file, graph } = await reading(async () => {
    const file = parseAutomationFile(content);
    const directory: Directory = await loadDirectory(actor);
    const choices: Map<string, Entry | null> = resolveChoices(file.refs, mapping, directory);
    return { file, graph: fromPortable(file.graph, file.refs, choices) };
  });
  const incomplete = graph.nodes.filter((node) => isUnmatched(JSON.stringify(node))).map((node) => node.id);
  const created = await create(actor, {
    name: file.name,
    description: file.description,
    graph,
    layout: file.layout,
    limits: file.limits,
  });
  await audit(actor, "imported", created.id, { incompleteSteps: incomplete.length });
  return { id: created.id, name: created.name, incompleteStepIds: incomplete };
}

export async function listVersionSummaries(
  actor: WorkspaceSearchActor,
  workflowId: string,
): Promise<VersionSummary[]> {
  assertAutomationsManage(actor);
  const [definition] = await db
    .select({ publishedVersionId: workflowDefinitions.publishedVersionId })
    .from(workflowDefinitions)
    .where(
      and(
        eq(workflowDefinitions.workspaceId, actor.workspaceId),
        eq(workflowDefinitions.id, workflowId),
        isNull(workflowDefinitions.deletedAt),
      ),
    )
    .limit(1);
  if (!definition) {
    const t = await getTranslations("server.automations.definitionService");
    throw ApiError.notFound(t("workflowNotFound"));
  }
  const rows = await db
    .select({
      id: workflowDefinitionVersions.id,
      version: workflowDefinitionVersions.version,
      publishedAt: workflowDefinitionVersions.publishedAt,
      createdAt: workflowDefinitionVersions.createdAt,
    })
    .from(workflowDefinitionVersions)
    .where(
      and(
        eq(workflowDefinitionVersions.workspaceId, actor.workspaceId),
        eq(workflowDefinitionVersions.workflowId, workflowId),
      ),
    )
    .orderBy(desc(workflowDefinitionVersions.version));
  return rows.map((row) => ({
    version: row.version,
    publishedAt: row.publishedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    live: row.id === definition.publishedVersionId,
  }));
}

/**
 * A graph as the API may hand it out: offer terms and private criteria only for
 * who may read them, and no credential typed into a request.
 */
export async function viewGraph(
  actor: WorkspaceSearchActor,
  graph: WorkflowGraphV2,
): Promise<{ graph: WorkflowGraphV2; withheld: boolean }> {
  const hidden = await hiddenText(actor);
  const offers = seesOfferTerms(actor.permissions);
  let withheld = false;
  const seen = walkGraph(graph, (value, { rule }) => {
    if (rule === "offerTerm" && !offers) {
      withheld = true;
      return undefined;
    }
    if (hidden && typeof value === "string" && hidden(value)) {
      withheld = true;
      return unmatched("privateText");
    }
    if (rule === "url" && typeof value === "string") return scrubUrl(value);
    if (rule === "headers") return scrubHeaders(value);
    if (rule === "body" && typeof value === "string") return scrubBody(value);
    return value;
  });
  return { graph: seen, withheld };
}

/** What changed from `before` to `after`, leaving out what the actor may not see. */
export async function diffVersions(
  actor: WorkspaceSearchActor,
  workflowId: string,
  before: VersionSide,
  after: VersionSide,
): Promise<VersionDiff> {
  assertAutomationsManage(actor);
  const [sides, directory, hidden] = await Promise.all([
    Promise.all([loadSide(actor, workflowId, before), loadSide(actor, workflowId, after)]),
    loadDirectory(actor),
    hiddenText(actor),
  ]);
  const offers = seesOfferTerms(actor.permissions);
  let withheld = false;
  const prose = (text: string) => {
    if (!hidden?.(text)) return text;
    withheld = true;
    return unmatched("privateText");
  };

  const side = (source: (typeof sides)[number]): DiffSide => {
    const graph = walkGraph(source.graph, (value, { rule }) => {
      if (rule === "offerTerm" && !offers) {
        withheld = true;
        return undefined;
      }
      if (hidden && typeof value === "string" && hidden(value)) {
        withheld = true;
        return unmatched("privateText");
      }
      return value;
    });
    // An id the actor has no record for says nothing to them.
    const named = walkGraph(graph, (value, { rule }) => {
      if (typeof rule !== "object" || rule.ref === "stageName" || rule.ref === "secret") return value;
      const name = (id: unknown) =>
        !id || isUnmatched(id)
          ? id
          : (directory[rule.ref].find((entry) => entry.id === id)?.label ?? unmatched("unknown"));
      return Array.isArray(value) ? value.map(name) : name(value);
    });
    return {
      graph,
      named,
      layout: source.layout,
      settings: { name: prose(source.name), description: source.description ? prose(source.description) : null, ...source.limits },
    };
  };

  const [left, right] = sides.map(side) as [DiffSide, DiffSide];
  const diff = diffVersionsOf(left, right, false);
  return { ...diff, withheld };
}

