import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ values: vi.fn(async () => undefined) }));

vi.mock("server-only", () => ({}));
vi.mock("@harly/db", () => ({
  candidatePortalNotifications: {},
  db: { insert: () => ({ values: mocks.values }) },
}));

import { createLocalizedPortalNotification } from "./notify";

beforeEach(() => {
  mocks.values.mockClear();
});

describe("createLocalizedPortalNotification", () => {
  it("stores the type, the params and an English fallback", async () => {
    await createLocalizedPortalNotification({
      workspaceId: "ws-1",
      candidateId: "cand-1",
      type: "application_hired",
      params: { jobTitle: "Engineer" },
      href: "/portal/applications/app-1",
    });

    expect(mocks.values).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "application_hired",
        title: "Congratulations! You've been hired for Engineer",
        body: "We're excited to have you on the team!",
        params: { jobTitle: "Engineer" },
        href: "/portal/applications/app-1",
      }),
    );
  });

  it("writes through the given transaction instead of the shared database", async () => {
    const txValues = vi.fn(async () => undefined);
    await createLocalizedPortalNotification({
      database: { insert: () => ({ values: txValues }) } as never,
      workspaceId: "ws-1",
      candidateId: "cand-1",
      type: "interview_canceled",
    });
    expect(txValues).toHaveBeenCalledTimes(1);
    expect(mocks.values).not.toHaveBeenCalled();
  });

  it("falls back to the type for one the catalog does not know", async () => {
    await createLocalizedPortalNotification({ workspaceId: "ws-1", candidateId: "cand-1", type: "something_new" });
    expect(mocks.values).toHaveBeenCalledWith(expect.objectContaining({ title: "something_new", body: null }));
  });
});
