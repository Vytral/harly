import type { ReactElement, ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ published: false }));

vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
vi.mock("@/features/auth/login-methods.server", () => ({
  getAvailableLoginMethods: async () => ({ password: true, passkey: false, magicLink: false, sso: false, social: [] }),
}));
vi.mock("@/features/auth/branding.server", () => ({ getAuthBranding: async () => ({ name: "Acme", logoUrl: null }) }));
vi.mock("@/features/career-page/data", () => ({ isRootBoardPublished: async () => m.published }));
vi.mock("./_components/login-form", () => ({ LoginForm: () => null }));
vi.mock("../_components/auth-shell", () => ({
  AuthShell: ({ children }: { children: ReactNode }) => children,
  AuthCard: () => null,
}));

import { OpenPositionsLink } from "../_components/open-positions-link";
import LoginPage from "./page";

type CardProps = { footer?: ReactElement };

async function cardFooter() {
  const shell = (await LoginPage({ searchParams: Promise.resolve({}) })) as ReactElement<{ children: ReactElement<CardProps> }>;
  return shell.props.children.props.footer;
}

describe("staff sign-in page", () => {
  beforeEach(() => {
    m.published = false;
  });

  it("points candidates to the open positions when the career site is published", async () => {
    m.published = true;
    expect((await cardFooter())?.type).toBe(OpenPositionsLink);
  });

  it("shows no jobs link when there is no published career site", async () => {
    expect(await cardFooter()).toBeUndefined();
  });
});
