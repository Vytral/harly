import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requirePagePermission: vi.fn(),
  can: vi.fn(),
  getRolePolicy: vi.fn(),
  getWorkspaceContext: vi.fn(),
  listCandidateDirectoryPage: vi.fn(),
  listTrashedCandidates: vi.fn(),
  listEmailTemplates: vi.fn(),
  listJobOptions: vi.fn(),
  listWorkspaceMembers: vi.fn(),
  getReviewQueue: vi.fn(),
}));

vi.mock("next/navigation", () => ({ notFound: vi.fn(), redirect: vi.fn() }));
vi.mock("next-intl/server", () => ({
  getTranslations: vi.fn(async () => (key: string) => key),
  getLocale: vi.fn(async () => "en"),
}));
vi.mock("@/features/workspaces/permissions-server", () => ({
  requirePagePermission: mocks.requirePagePermission,
  can: mocks.can,
  getRolePolicy: mocks.getRolePolicy,
}));
vi.mock("@/features/workspaces/context", () => ({ getWorkspaceContext: mocks.getWorkspaceContext }));
vi.mock("@/features/candidates/data", () => ({
  listCandidateDirectoryPage: mocks.listCandidateDirectoryPage,
  listTrashedCandidates: mocks.listTrashedCandidates,
}));
vi.mock("@/features/email-templates/data", () => ({ listEmailTemplates: mocks.listEmailTemplates }));
vi.mock("@/features/jobs/data", () => ({ listJobOptions: mocks.listJobOptions }));
vi.mock("@/features/jobs/hiring-team-data", () => ({ listWorkspaceMembers: mocks.listWorkspaceMembers }));
vi.mock("@/features/search/workspace-search", () => ({ resolveSearchActor: vi.fn(async () => ({})) }));
vi.mock("@/features/review/queue", () => ({ getReviewQueue: mocks.getReviewQueue }));
vi.mock("@/lib/gravatar", () => ({ getWorkspaceGravatarEnabled: vi.fn(async () => false) }));
vi.mock("@/features/candidates/CandidatesTable", () => ({ CandidatesTable: () => null }));
vi.mock("@/features/candidates/import/ImportCandidatesDrawer", () => ({ ImportCandidatesDrawer: () => null }));
vi.mock("@/features/candidates/TrashCandidateActions", () => ({ TrashCandidateActions: () => null }));
vi.mock("@/features/candidates/AddCandidateDrawer", () => ({ AddCandidateDrawer: () => null }));
vi.mock("@/features/saved-views/data", () => ({ listMySavedViews: vi.fn(async () => []) }));
vi.mock("@/features/saved-views/SavedViewsMenu", () => ({ SavedViewsMenu: () => null }));

import { CandidatesTable } from "@/features/candidates/CandidatesTable";

import CandidatesPage from "./page";

const UNRESTRICTED = { jobAccess: "all", departments: [], regions: [] };
const SCOPED = { jobAccess: "assigned", departments: [], regions: [] };

describe("candidates directory page: trash for job-limited roles", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getWorkspaceContext.mockResolvedValue({ organization: { id: "ws-1" }, user: { id: "user-1" }, roleKey: "recruiter" });
    mocks.can.mockResolvedValue(true);
    mocks.listCandidateDirectoryPage.mockResolvedValue({
      rows: [],
      moved: [],
      nextCursor: null,
      total: { value: 0, capped: false },
    });
    mocks.listTrashedCandidates.mockResolvedValue([]);
    mocks.listEmailTemplates.mockResolvedValue([]);
    mocks.listJobOptions.mockResolvedValue([]);
    mocks.listWorkspaceMembers.mockResolvedValue([]);
    mocks.getReviewQueue.mockResolvedValue({ total: 0, waitingOverWeek: 0, items: [] });
  });

  it("does not load trashed candidates for a role limited to specific jobs", async () => {
    mocks.getRolePolicy.mockResolvedValue({ permissions: ["candidates:view"], scope: SCOPED });

    await CandidatesPage({ searchParams: Promise.resolve({ view: "trash" }) });

    expect(mocks.listTrashedCandidates).not.toHaveBeenCalled();
    expect(mocks.listCandidateDirectoryPage).toHaveBeenCalled();
  });

  it("loads trashed candidates for an unrestricted role", async () => {
    mocks.getRolePolicy.mockResolvedValue({ permissions: ["candidates:view"], scope: UNRESTRICTED });

    await CandidatesPage({ searchParams: Promise.resolve({}) });

    expect(mocks.listTrashedCandidates).toHaveBeenCalledTimes(1);
  });
});

describe("candidates directory page: empty results", () => {
  type Node = { type?: unknown; props?: { children?: unknown } };
  function contains(node: unknown, type: unknown): boolean {
    if (Array.isArray(node)) return node.some((child) => contains(child, type));
    if (!node || typeof node !== "object") return false;
    const element = node as Node;
    return element.type === type || contains(element.props?.children, type);
  }
  const showsTable = async (searchParams: Record<string, string>) =>
    contains(await CandidatesPage({ searchParams: Promise.resolve(searchParams) }), CandidatesTable);

  beforeEach(() => {
    mocks.getRolePolicy.mockResolvedValue({ permissions: ["candidates:view"], scope: UNRESTRICTED });
  });

  it("keeps the search and filters when nothing matches them", async () => {
    for (const params of [{ q: "nobody" }, { dept: "Sales" }, { mine: "1" }, { stalled: "1" }, { status: "hired" }]) {
      expect(await showsTable(params as unknown as Record<string, string>), JSON.stringify(params)).toBe(true);
    }
  });

  it("shows the first-run state only for a directory with nobody in it", async () => {
    expect(await showsTable({})).toBe(false);
    expect(await showsTable({ sort: "name" })).toBe(false);
    // The old page number no longer narrows anything.
    expect(await showsTable({ page: "9" })).toBe(false);
  });
});
