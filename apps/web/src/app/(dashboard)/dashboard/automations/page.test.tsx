import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider, createTranslator } from "next-intl";
import en from "../../../../../messages/en.json";

const { isDemoMode, requirePagePermission, listWorkflows, getWorkspaceAutomationPolicy, listPendingWorkflowApprovals, serializeWorkflow } = vi.hoisted(() => ({
  isDemoMode: vi.fn(),
  requirePagePermission: vi.fn(),
  listWorkflows: vi.fn(),
  getWorkspaceAutomationPolicy: vi.fn(),
  listPendingWorkflowApprovals: vi.fn(),
  serializeWorkflow: vi.fn((value: unknown) => value),
}));

vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: string) => createTranslator({ locale: "en", messages: en, namespace } as never),
  getLocale: async () => "en",
}));
vi.mock("@harly/config", () => ({
  isDemoMode,
  loadHarlyConfig: () => ({ HARLY_URL: "https://ci.example.invalid" }),
}));
vi.mock("@/features/workspaces/permissions-server", () => ({ requirePagePermission }));
vi.mock("@/features/automations/data", () => ({
  listWorkflows,
  getWorkspaceAutomationPolicy,
  listPendingWorkflowApprovals,
  serializeWorkflow,
}));
vi.mock("@/features/automations/run-as", () => ({
  activeMemberNames: async () => [],
  runAsProblems: async () => new Map(),
}));
const actor = { workspaceId: "workspace-1", userId: "user-1" };
vi.mock("@/features/search/workspace-search", () => ({ resolveSearchActor: async () => actor }));
vi.mock("@/features/automations/activity/data", () => ({
  countAttention: async () => 0,
  listWorkflowStats: async () => [],
  listAttention: vi.fn(),
  listRuns: vi.fn(),
}));
vi.mock("@/features/automations/activity/ui/AutomationsTabs", () => ({
  AutomationsTabs: () => null,
}));
vi.mock("@/features/automations/activity/ui/RunList", () => ({ RunList: () => null }));
vi.mock("@/features/automations/AutomationsManager", () => ({
  AutomationsManager: () => null,
}));

import AutomationsPage from "./page";
import { AutomationsDemo } from "@/features/automations/AutomationsDemo";

describe("Automations page demo branch", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("shows fixed display-only examples without reading the shared workspace", async () => {
    isDemoMode.mockReturnValue(true);
    const page = await AutomationsPage({ searchParams: Promise.resolve({}) });

    expect((page as ReactElement).type).toBe(AutomationsDemo);
    expect(requirePagePermission).not.toHaveBeenCalled();
    expect(listWorkflows).not.toHaveBeenCalled();
    expect(getWorkspaceAutomationPolicy).not.toHaveBeenCalled();
    expect(listPendingWorkflowApprovals).not.toHaveBeenCalled();

    // AutomationsDemo is an async server component: resolve it before rendering.
    const element = page as ReactElement<Record<string, unknown>>;
    const resolved = await (element.type as (props: Record<string, unknown>) => Promise<ReactElement>)(element.props);
    const markup = renderToStaticMarkup(
      <NextIntlClientProvider locale="en" messages={en}>
        {resolved}
      </NextIntlClientProvider>,
    );
    expect(markup).toContain("Notify chat on new application");
    expect(markup).toContain("Starter recipes");
    expect(markup).toContain("View only");
    expect(markup).toContain("nothing runs and editing is off");
    expect(markup).toContain("Self-host Harly");
    // Display-only: no builder links, no toggles, no mutating controls.
    expect(markup).not.toContain("/dashboard/automations/");
    expect(markup).not.toContain("<button");
    expect(markup).not.toContain('role="switch"');
    expect(markup).not.toContain("Start from scratch");
    expect(markup).not.toContain("Publish");
  });

  it("keeps the normal manager and data loading when demo mode is off", async () => {
    isDemoMode.mockReturnValue(false);
    requirePagePermission.mockResolvedValue({
      organization: { id: "workspace-1" },
      user: { id: "user-1" },
    });
    listWorkflows.mockResolvedValue([]);
    getWorkspaceAutomationPolicy.mockResolvedValue({
      enabled: true,
      maxRunsPerMinute: 300,
      maxExternalActionsPerMinute: 150,
      maxConcurrentRuns: 20,
      pausedAt: null,
      pausedById: null,
      pauseReason: null,
    });
    listPendingWorkflowApprovals.mockResolvedValue([]);

    const page = await AutomationsPage({ searchParams: Promise.resolve({}) });

    expect(requirePagePermission).toHaveBeenCalledWith("automations:manage");
    expect(listWorkflows).toHaveBeenCalledWith("workspace-1");
    expect(getWorkspaceAutomationPolicy).toHaveBeenCalledWith("workspace-1");
    expect(listPendingWorkflowApprovals).toHaveBeenCalledWith({ actor });
    expect((page as ReactElement).type).not.toBe(AutomationsDemo);
  });
});
