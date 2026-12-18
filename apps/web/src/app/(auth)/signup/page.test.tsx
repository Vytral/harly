import type { ReactElement, ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ inviteOnly: false, published: false }));

vi.mock(
  "next-intl/server",
  async () => (await import("@/test-support/intl-server-mock")).intlServerMock,
);
vi.mock("@/features/auth/login-methods.server", () => ({
  getAvailableLoginMethods: async () => ({
    password: true,
    passkey: false,
    magicLink: false,
    sso: false,
    social: [],
  }),
}));
vi.mock("@/features/auth/branding.server", () => ({
  getAuthBranding: async () => ({ name: "Acme", logoUrl: null }),
}));
vi.mock("@/features/workspaces/data", () => ({
  getWorkspaceByInviteToken: async () => null,
}));
vi.mock("@/lib/self-host", () => ({
  organizationExists: async () => m.inviteOnly,
}));
vi.mock("@/features/career-page/data", () => ({
  isRootBoardPublished: async () => m.published,
}));
vi.mock("./_components/signup-form", () => ({ SignupForm: () => null }));
vi.mock("../_components/auth-shell", () => ({
  AuthShell: ({ children }: { children: ReactNode }) => children,
  AuthCard: () => null,
}));

import { OpenPositionsLink } from "../_components/open-positions-link";
import { SignupForm } from "./_components/signup-form";
import SignupPage from "./page";

type CardProps = {
  children?: ReactNode;
  footer?: ReactElement<{ children: ReactNode }>;
};

async function signupCard() {
  const shell = (await SignupPage({
    searchParams: Promise.resolve({}),
  })) as ReactElement<{
    children: ReactElement<CardProps>;
  }>;
  return shell.props.children;
}

describe("first-owner signup page", () => {
  beforeEach(() => {
    m.inviteOnly = false;
    m.published = false;
  });

  it("renders the signup form before the first organization exists", async () => {
    const card = await signupCard();

    expect(card.props.children).toMatchObject({ type: SignupForm });
  });

  it("shows open positions on the invite-only page when the career site is published", async () => {
    m.inviteOnly = true;
    m.published = true;

    const card = await signupCard();

    expect(card.props.footer?.props.children).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: OpenPositionsLink }),
      ]),
    );
  });
});
