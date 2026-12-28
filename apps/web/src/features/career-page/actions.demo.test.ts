import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requirePermission: vi.fn(),
  isLiveSandboxWorkspace: vi.fn(),
  write: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@harly/db", () => {
  const tx = {
    insert: () => ({
      values: () => Object.assign(Promise.resolve(), { onConflictDoNothing: async () => undefined }),
    }),
    select: () => ({ from: () => ({ where: () => ({ for: async () => [{ live: {}, draft: { id: "d", rev: "live:untouched", config: {} } }] }) }) }),
    update: () => ({ set: (row: unknown) => ({ where: async () => mocks.write(row) }) }),
  };
  return {
    db: { transaction: (run: (value: typeof tx) => unknown) => run(tx) },
    auditLogs: {},
    user: {},
    workspaceSettings: { organizationId: "organization_id" },
  };
});
vi.mock("drizzle-orm", () => ({
  eq: () => null,
  sql: (_parts: TemplateStringsArray, ...values: unknown[]) => values[0],
}));
vi.mock("@/features/career-page/preview", () => ({ createCareerPreviewPath: vi.fn() }));
vi.mock("@/features/workspaces/context", () => ({ getWorkspaceContext: async () => ({ organization: { slug: "sbx-1" } }) }));
vi.mock("@/lib/public-urls", () => ({ revalidatePublicBoard: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit-log", () => ({ sanitizeAuditMetadata: (value: unknown) => value }));
vi.mock("@/lib/logger", () => ({
  createLogger: () => ({ error: vi.fn(), info: vi.fn(), warn: vi.fn() }),
}));
vi.mock("@/features/workspaces/permissions-server", () => ({
  requirePermission: mocks.requirePermission,
}));
vi.mock("@/features/demo/sandbox-access", () => ({
  isLiveSandboxWorkspace: mocks.isLiveSandboxWorkspace,
}));

import { CAREER_PRESETS } from "./config";
import { publishCareerPageAction } from "./actions";

/** Publishes over the version of an untouched workspace. */
async function publish(config: unknown) {
  return publishCareerPageAction(config, "live:untouched");
}

/** What was written as the live page (the mocked `sql` keeps the JSON). */
const written = () =>
  JSON.parse((mocks.write.mock.calls[0][0] as { careerPageConfig: string }).careerPageConfig) as {
    language: string;
    seo: { indexable: boolean };
  };

vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);

describe("saveCareerPageConfigAction in the public demo", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  function allow() {
    mocks.requirePermission.mockResolvedValue({
      organization: { id: "org-1", slug: "sbx-1" },
      user: { id: "user-1", email: "a@b.c" },
    });
  }

  it("rejects the shared template workspace", async () => {
    vi.stubEnv("DEMO_MODE", "true");
    allow();
    mocks.isLiveSandboxWorkspace.mockResolvedValue(false);
    const result = await publish(CAREER_PRESETS.minimal());
    expect(result).toEqual({ success: false, error: "This action is disabled in the demo." });
    expect(mocks.write).not.toHaveBeenCalled();
  });

  it("publishes for a live sandbox but forces it out of search indexes", async () => {
    vi.stubEnv("DEMO_MODE", "true");
    allow();
    mocks.isLiveSandboxWorkspace.mockResolvedValue(true);
    const config = CAREER_PRESETS.minimal();
    config.seo.indexable = true;
    const result = await publish(config);
    expect(result).toMatchObject({ success: true });
    expect(written().seo.indexable).toBe(false);
  });

  it("leaves normal installs untouched", async () => {
    allow();
    const config = CAREER_PRESETS.minimal();
    config.seo.indexable = true;
    expect(await publish(config)).toMatchObject({ success: true });
    expect(mocks.isLiveSandboxWorkspace).not.toHaveBeenCalled();
    expect(written().seo.indexable).toBe(true);
  });

  it("saves the career site language the recruiter picked", async () => {
    allow();
    const config = CAREER_PRESETS.minimal();
    config.language = "es";
    expect(await publish(config)).toMatchObject({ success: true });
    expect(written().language).toBe("es");
  });

  it("refuses a language the app does not support", async () => {
    allow();
    const config = { ...CAREER_PRESETS.minimal(), language: "xx" };
    const result = await publish(config);
    expect(result.success).toBe(false);
    expect(mocks.write).not.toHaveBeenCalled();
  });
});
