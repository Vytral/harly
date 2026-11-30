import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  select: vi.fn(),
  getWorkspaceContextOrNull: vi.fn(),
  requireCandidatePermission: vi.fn(),
  readFile: vi.fn(),
  getLocalUploadPath: vi.fn(),
}));

vi.mock("drizzle-orm", () => ({ and: vi.fn(), eq: vi.fn(), or: vi.fn(), sql: vi.fn() }));
vi.mock("@harly/db", () => ({
  db: { select: mocks.select },
  candidateFiles: { workspaceId: "workspaceId", candidateId: "candidateId", fileUrl: "fileUrl" },
}));
vi.mock("@harly/storage", () => ({
  getLocalUploadPath: mocks.getLocalUploadPath,
}));
vi.mock("node:fs/promises", () => ({
  readFile: mocks.readFile,
}));

vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContextOrNull: mocks.getWorkspaceContextOrNull,
}));
vi.mock("@/features/workspaces/permissions-server", () => ({
  requireCandidatePermission: mocks.requireCandidatePermission,
}));

import { GET } from "./[...key]/route";
import { isPrivateResumeStorageKey, isPublicUploadStorageKey } from "@/lib/upload-access";

function makeSelectReturning(rows: unknown[]) {
  const builder: Record<string, unknown> = {
    from: () => builder,
    where: () => builder,
    limit: async () => rows,
  };
  return builder;
}

describe("local upload serving", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireCandidatePermission.mockResolvedValue(undefined);
    mocks.readFile.mockResolvedValue(new Uint8Array([37, 80, 68, 70]));
    mocks.getLocalUploadPath.mockReturnValue("/tmp/candidate.pdf");
  });

  it("classifies resumes as private while leaving images public", () => {
    expect(isPrivateResumeStorageKey("workspaces/ws-1/resumes/cv.pdf")).toBe(true);
    expect(isPrivateResumeStorageKey("resumes/legacy/cv.pdf")).toBe(true);
    expect(isPrivateResumeStorageKey("workspaces/ws-1/images/avatar.png")).toBe(false);
  });

  it("only treats images and logos as publicly servable", () => {
    expect(isPublicUploadStorageKey("workspaces/ws-1/images/x/logo.png")).toBe(true);
    expect(isPublicUploadStorageKey("images/legacy/logo.png")).toBe(true);
    expect(isPublicUploadStorageKey("logos/legacy.png")).toBe(true);
    expect(isPublicUploadStorageKey("workspaces/ws-1/offers/abc.pdf")).toBe(false);
    expect(isPublicUploadStorageKey("workspaces/ws-1/signatures/signed/abc.pdf")).toBe(false);
    expect(isPublicUploadStorageKey("workspaces/ws-1/documents/abc/contract.pdf")).toBe(false);
  });

  it.each([
    ["offers", ["workspaces", "ws-1", "offers", "abc.pdf"]],
    ["signatures", ["workspaces", "ws-1", "signatures", "signed", "abc.pdf"]],
    ["documents", ["workspaces", "ws-1", "documents", "abc", "contract.pdf"]],
  ])("does not serve %s by URL alone", async (_name, key) => {
    const response = await GET(new Request("http://harly.test/uploads/x.pdf"), {
      params: Promise.resolve({ key }),
    });

    expect(response.status).toBe(404);
    expect(mocks.readFile).not.toHaveBeenCalled();
  });

  it("serves uploaded SVG logos as safe inline images", async () => {
    mocks.readFile.mockResolvedValue(
      new TextEncoder().encode('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"></svg>'),
    );
    const response = await GET(new Request("http://harly.test/uploads/logo.svg"), {
      params: Promise.resolve({
        key: ["workspaces", "ws-1", "images", "logo.svg"],
      }),
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("image/svg+xml");
    expect(response.headers.get("Content-Disposition")).toBeNull();
    expect(response.headers.get("Content-Security-Policy")).toContain("sandbox");
  });

  it("does not serve a public upload whose bytes are not the claimed image type", async () => {
    mocks.readFile.mockResolvedValue(new TextEncoder().encode("<html><script>alert(1)</script></html>"));
    const response = await GET(new Request("http://harly.test/uploads/x.png"), {
      params: Promise.resolve({ key: ["workspaces", "ws-1", "images", "x", "evil.png"] }),
    });
    expect(response.status).toBe(404);

    mocks.readFile.mockResolvedValue(new TextEncoder().encode("<html>hi</html>"));
    const svg = await GET(new Request("http://harly.test/uploads/x.svg"), {
      params: Promise.resolve({ key: ["workspaces", "ws-1", "images", "x", "evil.svg"] }),
    });
    expect(svg.status).toBe(404);
  });

  it("serves a real PNG inline and rejects a PDF renamed to .png", async () => {
    mocks.readFile.mockResolvedValue(
      new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]),
    );
    const ok = await GET(new Request("http://harly.test/uploads/x.png"), {
      params: Promise.resolve({ key: ["workspaces", "ws-1", "images", "x", "a.png"] }),
    });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("Content-Disposition")).toBeNull();

    mocks.readFile.mockResolvedValue(new Uint8Array([37, 80, 68, 70, 45]));
    const bad = await GET(new Request("http://harly.test/uploads/x.png"), {
      params: Promise.resolve({ key: ["workspaces", "ws-1", "images", "x", "a.png"] }),
    });
    expect(bad.status).toBe(404);
  });

  it("serves non-image resumes as attachments", async () => {
    mocks.getWorkspaceContextOrNull.mockResolvedValue({ organization: { id: "ws-1" } });
    mocks.select.mockReturnValue(
      makeSelectReturning([{ candidateId: "candidate-1", fileUrl: "/uploads/workspaces/ws-1/resumes/cv.pdf" }]),
    );
    const response = await GET(new Request("http://harly.test/uploads/cv.pdf"), {
      params: Promise.resolve({ key: ["workspaces", "ws-1", "resumes", "cv.pdf"] }),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Disposition")).toBe("attachment");
  });

  it("does not serve a resume to an anonymous URL request", async () => {
    mocks.getWorkspaceContextOrNull.mockResolvedValue(null);

    const response = await GET(new Request("http://harly.test/uploads/cv.pdf"), {
      params: Promise.resolve({ key: ["workspaces", "ws-1", "resumes", "cv.pdf"] }),
    });

    expect(response.status).toBe(404);
  });

  it("does not serve a resume to a workspace member without candidate access", async () => {
    mocks.getWorkspaceContextOrNull.mockResolvedValue({
      organization: { id: "ws-1" },
    });
    mocks.select.mockReturnValue(
      makeSelectReturning([
        {
          candidateId: "candidate-1",
          fileUrl: "/uploads/workspaces/ws-1/resumes/cv.pdf",
        },
      ]),
    );
    mocks.requireCandidatePermission.mockRejectedValue(new Error("forbidden"));

    const response = await GET(new Request("http://harly.test/uploads/cv.pdf"), {
      params: Promise.resolve({ key: ["workspaces", "ws-1", "resumes", "cv.pdf"] }),
    });

    expect(response.status).toBe(404);
    expect(mocks.requireCandidatePermission).toHaveBeenCalledWith(
      "candidates:view",
      "candidate-1",
    );
    expect(mocks.readFile).not.toHaveBeenCalled();
  });

  it("resolves legacy keys to a workspace-owned candidate file before serving", async () => {
    mocks.getWorkspaceContextOrNull.mockResolvedValue({
      organization: { id: "ws-1" },
    });
    mocks.select.mockReturnValue(
      makeSelectReturning([
        {
          candidateId: "candidate-1",
          fileUrl: "/uploads/resumes/legacy/candidate-1/cv.pdf",
        },
      ]),
    );

    const response = await GET(new Request("http://harly.test/uploads/cv.pdf"), {
      params: Promise.resolve({
        key: ["resumes", "legacy", "candidate-1", "cv.pdf"],
      }),
    });

    expect(response.status).toBe(200);
    expect(mocks.requireCandidatePermission).toHaveBeenCalledWith(
      "candidates:view",
      "candidate-1",
    );
    expect(mocks.readFile).toHaveBeenCalledWith("/tmp/candidate.pdf");
  });

  it("does not serve a legacy key that has no workspace-owned file record", async () => {
    mocks.getWorkspaceContextOrNull.mockResolvedValue({
      organization: { id: "ws-1" },
    });
    mocks.select.mockReturnValue(makeSelectReturning([]));

    const response = await GET(new Request("http://harly.test/uploads/cv.pdf"), {
      params: Promise.resolve({
        key: ["resumes", "legacy", "candidate-1", "cv.pdf"],
      }),
    });

    expect(response.status).toBe(404);
    expect(mocks.requireCandidatePermission).not.toHaveBeenCalled();
    expect(mocks.readFile).not.toHaveBeenCalled();
  });
});
