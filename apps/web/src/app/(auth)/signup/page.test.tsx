import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  organizationExists: vi.fn(),
  getWorkspaceByInviteToken: vi.fn(),
  isRootBoardPublished: vi.fn(),
}));

vi.mock("next-intl/server", () => ({
  getTranslations: vi.fn(async () => Object.assign((key: string) => key, { rich: (key: string) => key })),
}));
vi.mock("@/features/auth/login-methods.server", () => ({ getAvailableLoginMethods: vi.fn(async () => ({ social: [] })) }));
vi.mock("@/features/auth/branding.server", () => ({ getAuthBranding: vi.fn(async () => null) }));
vi.mock("@/lib/self-host", () => ({ organizationExists: mocks.organizationExists }));
vi.mock("@/features/workspaces/data", () => ({ getWorkspaceByInviteToken: mocks.getWorkspaceByInviteToken }));
vi.mock("@/features/career-page/data", () => ({ isRootBoardPublished: mocks.isRootBoardPublished }));
vi.mock("../_components/auth-shell", () => ({
  AuthShell: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
  AuthCard: ({ children, footer }: { children: React.ReactNode; footer: React.ReactNode }) => <div>{children}{footer}</div>,
}));
vi.mock("../_components/open-positions-link", () => ({ OpenPositionsLink: () => <i>open-positions</i> }));
vi.mock("./_components/signup-form", () => ({ SignupForm: () => <form>signup-form</form> }));

import SignupPage from "./page";

const render = async (invite?: string) =>
  renderToStaticMarkup(await SignupPage({ searchParams: Promise.resolve({ invite }) }));

describe("signup page", () => {
  beforeEach(() => {
    mocks.organizationExists.mockResolvedValue(true);
    mocks.getWorkspaceByInviteToken.mockResolvedValue(null);
    mocks.isRootBoardPublished.mockResolvedValue(true);
  });

  it("lets the first owner create an account on a new installation", async () => {
    mocks.organizationExists.mockResolvedValue(false);
    mocks.isRootBoardPublished.mockResolvedValue(false);
    const html = await render();
    expect(html).toContain("signup-form");
    expect(html).not.toContain("open-positions");
  });

  it("lets someone with an invite link create an account", async () => {
    mocks.getWorkspaceByInviteToken.mockResolvedValue({ organizationName: "Acme" });
    const html = await render("token");
    expect(html).toContain("signup-form");
    expect(html).not.toContain("open-positions");
  });

  it("points candidates to the open positions when signups are invite-only", async () => {
    const html = await render();
    expect(html).toContain("inviteOnly");
    expect(html).not.toContain("signup-form");
    expect(html).toContain("open-positions");

    mocks.isRootBoardPublished.mockResolvedValue(false);
    expect(await render()).not.toContain("open-positions");
  });
});
