import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";

import { auditLogs, db, user, workspaceSettings } from "@harly/db";
import { isDemoMode } from "@harly/config";

import { isLiveSandboxWorkspace } from "@/features/demo/sandbox-access";
import { requirePermission } from "@/features/workspaces/permissions-server";
import { sanitizeAuditMetadata } from "@/lib/audit-log";

import { careerPageConfigSchema, normalizeCareerPageConfig, type CareerPageConfig } from "./config";

/**
 * The builder's draft of the career page. `workspace_settings.career_page_config`
 * is the live page and the only thing public reads use; `career_page_draft` is
 * read here alone.
 *
 * Every write names the `version` it started from, so it never replaces work
 * the writer has not seen. All functions act on the signed-in workspace and
 * require `settings:edit`.
 */

type StoredDraft = {
  /** Kept from the first save until publish or discard; preview links name it. */
  id: string;
  /** Changes on every save. */
  rev: string;
  config: CareerPageConfig;
  updatedAt: string;
  updatedById: string;
};

export type CareerPageState = {
  /** What the builder edits: the draft when there is one, else the live page. */
  config: CareerPageConfig;
  hasDraft: boolean;
  version: string;
};

export type CareerPageWriteResult =
  | ({ status: "ok" } & CareerPageState)
  | ({ status: "conflict"; changedBy: string | null; changedAt: string | null } & CareerPageState)
  | { status: "forbidden" | "demo" | "invalid" };

/** JSON with sorted keys: jsonb does not keep the order an object was written in. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1)))
      : item,
  );
}

const same = (a: CareerPageConfig, b: CareerPageConfig) => canonical(a) === canonical(b);

export function readStoredDraft(raw: unknown): StoredDraft | null {
  if (!raw || typeof raw !== "object") return null;
  const draft = raw as Partial<StoredDraft>;
  if (typeof draft.id !== "string" || typeof draft.rev !== "string" || !draft.config) return null;
  return {
    id: draft.id,
    rev: draft.rev,
    config: normalizeCareerPageConfig(draft.config),
    updatedAt: draft.updatedAt ?? "",
    updatedById: draft.updatedById ?? "",
  };
}

function stateOf(live: CareerPageConfig, draft: StoredDraft | null): CareerPageState {
  return {
    config: draft?.config ?? live,
    hasDraft: draft !== null,
    version: draft?.rev ?? `live:${createHash("sha256").update(canonical(live)).digest("base64url")}`,
  };
}

async function editorContext() {
  let context;
  try {
    context = await requirePermission("settings:edit");
  } catch {
    return { error: "forbidden" as const };
  }
  // The public board is served under the demo's own domain. Only a visitor's
  // private sandbox may change it (never the shared template), and a sandbox
  // board is always kept out of search indexes.
  const sandbox = isDemoMode() && (await isLiveSandboxWorkspace(context.organization.id));
  if (isDemoMode() && !sandbox) return { error: "demo" as const };
  return { context, sandbox };
}

function parseSubmitted(raw: unknown, sandbox: boolean): CareerPageConfig | null {
  const parsed = careerPageConfigSchema.safeParse(raw);
  if (!parsed.success) return null;
  const config = normalizeCareerPageConfig(parsed.data);
  return sandbox ? { ...config, seo: { ...config.seo, indexable: false } } : config;
}

export async function getCareerPageEditorState(): Promise<CareerPageState> {
  const { organization } = await requirePermission("settings:edit");
  const [row] = await db
    .select({ live: workspaceSettings.careerPageConfig, draft: workspaceSettings.careerPageDraft })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, organization.id))
    .limit(1);
  return stateOf(normalizeCareerPageConfig(row?.live), readStoredDraft(row?.draft));
}

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Runs `write` with the workspace's row locked, so writers take turns. */
async function withLockedPage(
  workspaceId: string,
  write: (tx: Transaction, live: CareerPageConfig, draft: StoredDraft | null) => Promise<CareerPageWriteResult>,
) {
  return db.transaction(async (tx) => {
    await tx.insert(workspaceSettings).values({ organizationId: workspaceId }).onConflictDoNothing();
    const [row] = await tx
      .select({ live: workspaceSettings.careerPageConfig, draft: workspaceSettings.careerPageDraft })
      .from(workspaceSettings)
      .where(eq(workspaceSettings.organizationId, workspaceId))
      .for("update");
    return write(tx, normalizeCareerPageConfig(row?.live), readStoredDraft(row?.draft));
  });
}

async function conflict(
  tx: Transaction,
  live: CareerPageConfig,
  draft: StoredDraft | null,
): Promise<CareerPageWriteResult> {
  const [author] = draft
    ? await tx.select({ name: user.name }).from(user).where(eq(user.id, draft.updatedById)).limit(1)
    : [];
  return {
    status: "conflict",
    changedBy: author?.name ?? null,
    changedAt: draft?.updatedAt || null,
    ...stateOf(live, draft),
  };
}

/** A draft write leaves `updated_at` alone: the sitemap dates the live board with it. */
const draftColumns = (draft: StoredDraft | null) => ({
  careerPageDraft: draft,
  updatedAt: sql`${workspaceSettings.updatedAt}`,
});

export async function saveCareerPageDraft(raw: unknown, version: string): Promise<CareerPageWriteResult> {
  const editor = await editorContext();
  if ("error" in editor) return { status: editor.error! };
  const config = parseSubmitted(raw, editor.sandbox);
  if (!config) return { status: "invalid" };
  const { organization, user: actor } = editor.context;

  return withLockedPage(organization.id, async (tx, live, draft) => {
    const current = stateOf(live, draft);
    if (same(config, current.config)) return { status: "ok", ...current };
    if (version !== current.version) return conflict(tx, live, draft);

    // Editing back to the live page leaves nothing to publish.
    const next: StoredDraft | null = same(config, live)
      ? null
      : {
          id: draft?.id ?? randomUUID(),
          rev: randomUUID(),
          config,
          updatedAt: new Date().toISOString(),
          updatedById: actor.id,
        };
    await tx
      .update(workspaceSettings)
      .set(draftColumns(next))
      .where(eq(workspaceSettings.organizationId, organization.id));
    return { status: "ok", ...stateOf(live, next) };
  });
}

/** Makes `raw` the live page and drops the draft, with its audit entry. */
export async function publishCareerPage(raw: unknown, version: string): Promise<CareerPageWriteResult> {
  const editor = await editorContext();
  if ("error" in editor) return { status: editor.error! };
  const config = parseSubmitted(raw, editor.sandbox);
  if (!config) return { status: "invalid" };
  const { organization, user: actor } = editor.context;

  return withLockedPage(organization.id, async (tx, live, draft) => {
    const current = stateOf(live, draft);
    if (!draft && same(config, live)) return { status: "ok", ...current };
    if (version !== current.version && !same(config, current.config)) return conflict(tx, live, draft);

    await tx
      .update(workspaceSettings)
      // The hiring compliance and job alert settings share this JSON column but
      // are saved from Settings > Hiring; the builder never sends them, so keep them.
      .set({
        careerPageConfig: sql`${JSON.stringify(config)}::jsonb || jsonb_strip_nulls(jsonb_build_object('compliance', ${workspaceSettings.careerPageConfig} -> 'compliance', 'jobAlerts', ${workspaceSettings.careerPageConfig} -> 'jobAlerts'))`,
        careerPageDraft: null,
        updatedAt: new Date(),
      })
      .where(eq(workspaceSettings.organizationId, organization.id));
    await tx.insert(auditLogs).values({
      workspaceId: organization.id,
      actorId: actor.id,
      actorEmail: actor.email,
      action: "career_page.updated",
      resourceType: "career_page",
      resourceId: organization.id,
      metadata: sanitizeAuditMetadata({ template: config.template, indexable: config.seo.indexable }),
    });
    return { status: "ok", ...stateOf(config, null) };
  });
}

export async function discardCareerPageDraft(version: string): Promise<CareerPageWriteResult> {
  const editor = await editorContext();
  if ("error" in editor) return { status: editor.error! };
  const { organization, user: actor } = editor.context;

  return withLockedPage(organization.id, async (tx, live, draft) => {
    if (!draft) return { status: "ok", ...stateOf(live, null) };
    if (version !== draft.rev) return conflict(tx, live, draft);

    await tx
      .update(workspaceSettings)
      .set(draftColumns(null))
      .where(eq(workspaceSettings.organizationId, organization.id));
    await tx.insert(auditLogs).values({
      workspaceId: organization.id,
      actorId: actor.id,
      actorEmail: actor.email,
      action: "career_page.draft_discarded",
      resourceType: "career_page",
      resourceId: organization.id,
    });
    return { status: "ok", ...stateOf(live, null) };
  });
}
