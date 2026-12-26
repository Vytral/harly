import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ destination: null as string | null }));
vi.mock("next/headers", () => ({
  headers: async () =>
    new Headers(m.destination ? { "x-harly-portal-destination": m.destination } : {}),
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`redirect:${url}`);
  },
}));

import { redirectToPortalLogin } from "./portal-login-redirect";

beforeEach(() => {
  m.destination = null;
});

describe("redirectToPortalLogin (a page whose session cookie is stale)", () => {
  it("keeps the page that was asked for", async () => {
    m.destination = "/portal/applications/app1";
    await expect(redirectToPortalLogin()).rejects.toThrow(
      "redirect:/portal/login?next=%2Fportal%2Fapplications%2Fapp1",
    );
  });

  it("ignores a destination that is not a safe portal path", async () => {
    m.destination = "//evil.example";
    await expect(redirectToPortalLogin()).rejects.toThrow(/^redirect:\/portal\/login$/);
  });
});
