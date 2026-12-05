import { describe, expect, it, vi } from "vitest";

vi.mock("@harly/db", () => ({ db: {}, organization: {} }));
vi.mock("drizzle-orm", () => ({ eq: vi.fn() }));

import { convertAndStoreLogo, isOwnLogoStorageKey } from "./logo-convert";

describe("isOwnLogoStorageKey", () => {
  it("accepts only the workspace's own images and logos", () => {
    expect(isOwnLogoStorageKey("org1", "workspaces/org1/images/a.png")).toBe(true);
    expect(isOwnLogoStorageKey("org1", "logos/org1/email.png")).toBe(true);
    expect(isOwnLogoStorageKey("org1", "workspaces/org2/images/a.png")).toBe(false);
    expect(isOwnLogoStorageKey("org1", "workspaces/org1/resumes/cv.pdf")).toBe(false);
    expect(isOwnLogoStorageKey("org1", "workspaces/org1/images/../../org2/images/a.png")).toBe(false);
    expect(isOwnLogoStorageKey("org1", "logos/org2/email.png")).toBe(false);
  });
});

describe("convertAndStoreLogo", () => {
  it("never reads storage keys outside the workspace", async () => {
    const read = vi.fn();
    await expect(
      convertAndStoreLogo({
        organizationId: "org1",
        logoUrl: "/uploads/workspaces/org2/resumes/x/cv.pdf",
        storage: { read, put: vi.fn(), getPresignedUploadUrl: vi.fn() },
      }),
    ).rejects.toThrow(/workspace/);
    expect(read).not.toHaveBeenCalled();
  });
});
