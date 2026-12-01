import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  rootSlug: "acme" as string | null,
  permanentRedirect: vi.fn((href: string) => {
    throw new Error(`redirect:${href}`);
  }),
  revalidatePath: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ permanentRedirect: m.permanentRedirect }));
vi.mock("next/cache", () => ({ revalidatePath: m.revalidatePath }));
vi.mock("@/lib/public-workspace", () => ({ getPublicWorkspaceSlug: async () => m.rootSlug }));
vi.mock("@/lib/public-origin", () => ({ getHarlyPublicOrigin: () => "https://careers.example.com" }));

import {
  getPublicBoardBase,
  getPublicBoardLinks,
  redirectRootWorkspaceBoard,
  revalidatePublicBoard,
} from "./public-urls";

describe("public URL resolver", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.rootSlug = "acme";
  });

  it("resolves the root workspace to the site root and others to /board/<slug>", async () => {
    expect(await getPublicBoardBase("acme")).toBe("");
    expect(await getPublicBoardBase("beta")).toBe("/board/beta");
    expect((await getPublicBoardLinks("acme")).jobUrl("engineer")).toBe(
      "https://careers.example.com/jobs/engineer",
    );
    expect((await getPublicBoardLinks("beta")).boardUrl).toBe("https://careers.example.com/board/beta");
  });

  it("redirects /board/<root-slug>/... permanently to the root path with its query", async () => {
    await expect(
      redirectRootWorkspaceBoard("acme", ["jobs", "engineer"], { preview: "1" }),
    ).rejects.toThrow("redirect:/jobs/engineer?preview=1");
    await expect(redirectRootWorkspaceBoard("acme", [])).rejects.toThrow("redirect:/");
  });

  it("leaves other workspaces' boards alone", async () => {
    await expect(redirectRootWorkspaceBoard("beta", ["jobs", "engineer"])).resolves.toBeUndefined();
    m.rootSlug = null;
    await expect(redirectRootWorkspaceBoard("acme", [])).resolves.toBeUndefined();
    expect(m.permanentRedirect).not.toHaveBeenCalled();
  });

  it("revalidates both URL forms of a board and its jobs", () => {
    revalidatePublicBoard("acme", ["engineer"]);
    expect(m.revalidatePath.mock.calls.map(([path]) => path)).toEqual([
      "/",
      "/jobs/engineer",
      "/board/acme",
      "/board/acme/jobs/engineer",
      "/sitemap.xml",
    ]);
  });
});
