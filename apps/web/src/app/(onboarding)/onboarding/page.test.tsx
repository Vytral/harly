import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ context: vi.fn(), demo: vi.fn(() => false) }));

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));
vi.mock("next-intl/server", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@harly/config", () => ({ isDemoMode: mocks.demo }));
vi.mock("@harly/db", () => ({
  customRoles: {},
  passkeys: {},
  user: {},
  workspaceSettings: {},
  db: {
    select: () => ({ from: () => ({ where: () => ({ limit: async () => [{ onboardingCompletedAt: new Date() }] }) }) }),
  },
}));
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: async () => ({ user: { id: "u", name: "Synthetic" } }) } } }));
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: vi.fn(),
  getWorkspaceContextOrNull: mocks.context,
}));
vi.mock("@/features/security/data", () => ({ getWorkspaceSecuritySettings: vi.fn() }));
vi.mock("@/lib/ai/config", () => ({ getWorkspaceAiStatus: vi.fn() }));
vi.mock("@/lib/self-host", () => ({ organizationExists: async () => true }));
vi.mock("@/features/onboarding/OwnerOnboarding", () => ({ OwnerOnboarding: () => null }));
vi.mock("@/features/onboarding/RecruiterOnboarding", () => ({ RecruiterOnboarding: () => null }));
vi.mock("@/features/portal-setup/creator", () => ({ createdWorkspace: vi.fn() }));

import OnboardingPage from "./page";

describe("onboarding once it has been finished", () => {
  beforeEach(() => mocks.context.mockReset());

  it("goes into the app while there is a workspace", async () => {
    mocks.context.mockResolvedValue({ roleKey: "recruiter" });
    await expect(OnboardingPage()).rejects.toThrow("redirect:/dashboard");
  });

  it("does not send a removed member back to the dashboard, which would return them here", async () => {
    mocks.context.mockResolvedValue(null);
    await expect(OnboardingPage()).rejects.toThrow("redirect:/no-workspace");
  });
});
