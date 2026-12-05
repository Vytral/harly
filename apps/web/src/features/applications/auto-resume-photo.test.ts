import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  selectResults: [] as unknown[][],
  updateResult: [] as unknown[],
  set: vi.fn(),
  read: vi.fn(),
  put: vi.fn(),
  del: vi.fn(),
  extract: vi.fn(),
  logError: vi.fn(),
}));

/** A query builder whose every chained call returns itself and which resolves to `result`. */
function chain(result: () => unknown) {
  const proxy: unknown = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === "then") {
          return (resolve: (value: unknown) => void, reject: (e: unknown) => void) => {
            try {
              resolve(result());
            } catch (error) {
              reject(error);
            }
          };
        }
        return () => proxy;
      },
    },
  );
  return proxy;
}

vi.mock("@harly/db", () => ({
  db: {
    select: () => chain(() => mocks.selectResults.shift() ?? []),
    update: () => ({
      set: (values: unknown) => {
        mocks.set(values);
        return chain(() => mocks.updateResult);
      },
    }),
  },
  candidates: { id: "id", workspaceId: "workspaceId", avatarUrl: "avatarUrl", updatedAt: "u" },
  candidateFiles: {
    fileUrl: "fileUrl",
    fileType: "fileType",
    fileSize: "fileSize",
    workspaceId: "w",
    candidateId: "c",
    createdAt: "createdAt",
  },
  workspaceSettings: { useResumePhoto: "useResumePhoto", organizationId: "organizationId" },
}));
vi.mock("@/lib/storage", () => ({
  storage: { read: mocks.read, put: mocks.put, delete: mocks.del },
}));
vi.mock("@/lib/resume/extract-photo", () => ({ extractResumePhoto: mocks.extract }));
vi.mock("@/lib/logger", () => ({
  createLogger: () => ({ error: mocks.logError, warn: vi.fn(), info: vi.fn() }),
}));

import { scheduleApplicationResumePhoto } from "./auto-resume-photo";

const RESUME_URL = "/uploads/workspaces/ws-1/resumes/abc/cv.pdf";
const PHOTO = {
  buffer: Buffer.from("webp"),
  contentType: "image/webp",
  extension: "webp",
  width: 300,
  height: 300,
};

function queue(opts: {
  avatarUrl?: string | null;
  settings?: { useResumePhoto: boolean } | null;
  file?: { fileUrl: string; fileType: string; fileSize: number } | null;
}) {
  mocks.selectResults.push(
    [{ avatarUrl: opts.avatarUrl ?? null }],
    opts.settings === null ? [] : [opts.settings ?? { useResumePhoto: true }],
    opts.file === null
      ? []
      : [opts.file ?? { fileUrl: RESUME_URL, fileType: "application/pdf", fileSize: 1000 }],
  );
}

describe("scheduleApplicationResumePhoto", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.selectResults.length = 0;
    mocks.updateResult = [{ id: "cand-1" }];
    mocks.read.mockResolvedValue(Buffer.from("%PDF-1.7"));
    mocks.put.mockResolvedValue(undefined);
    mocks.del.mockResolvedValue(undefined);
    mocks.extract.mockResolvedValue(PHOTO);
  });

  it("stores the portrait and sets it as the avatar", async () => {
    queue({});
    await scheduleApplicationResumePhoto("cand-1", "ws-1");

    expect(mocks.extract).toHaveBeenCalledWith(
      expect.objectContaining({ mimeType: "application/pdf" }),
    );
    expect(mocks.put).toHaveBeenCalledWith(
      expect.stringMatching(/^workspaces\/ws-1\/images\/.+\.webp$/),
      PHOTO.buffer,
      "image/webp",
    );
    expect(mocks.set).toHaveBeenCalledWith(
      expect.objectContaining({
        avatarUrl: expect.stringMatching(/^\/api\/storage\/image\?key=workspaces%2Fws-1%2Fimages%2F/),
      }),
    );
  });

  it("does nothing when the candidate already has a photo", async () => {
    queue({ avatarUrl: "/api/storage/image?key=x.webp" });
    await scheduleApplicationResumePhoto("cand-1", "ws-1");
    expect(mocks.read).not.toHaveBeenCalled();
    expect(mocks.set).not.toHaveBeenCalled();
  });

  it("does nothing when the workspace turned the setting off", async () => {
    queue({ settings: { useResumePhoto: false } });
    await scheduleApplicationResumePhoto("cand-1", "ws-1");
    expect(mocks.read).not.toHaveBeenCalled();
    expect(mocks.set).not.toHaveBeenCalled();
  });

  it("treats a workspace without a settings row as on", async () => {
    queue({ settings: null });
    await scheduleApplicationResumePhoto("cand-1", "ws-1");
    expect(mocks.set).toHaveBeenCalled();
  });

  it("does nothing when there is no resume, or it is not a workspace resume key", async () => {
    queue({ file: null });
    await scheduleApplicationResumePhoto("cand-1", "ws-1");
    queue({ file: { fileUrl: "/uploads/workspaces/other/resumes/a/cv.pdf", fileType: "application/pdf", fileSize: 10 } });
    await scheduleApplicationResumePhoto("cand-1", "ws-1");
    expect(mocks.read).not.toHaveBeenCalled();
  });

  it("changes nothing when the resume has no portrait", async () => {
    queue({});
    mocks.extract.mockResolvedValue(null);
    await scheduleApplicationResumePhoto("cand-1", "ws-1");
    expect(mocks.put).not.toHaveBeenCalled();
    expect(mocks.set).not.toHaveBeenCalled();
  });

  it("removes the stored image when an avatar was set in the meantime", async () => {
    queue({});
    mocks.updateResult = [];
    await scheduleApplicationResumePhoto("cand-1", "ws-1");
    expect(mocks.del).toHaveBeenCalledWith(mocks.put.mock.calls[0][0]);
  });

  it("logs and swallows a failure", async () => {
    queue({});
    mocks.read.mockRejectedValue(new Error("storage down"));
    await expect(scheduleApplicationResumePhoto("cand-1", "ws-1")).resolves.toBeUndefined();
    expect(mocks.logError).toHaveBeenCalled();
  });
});
