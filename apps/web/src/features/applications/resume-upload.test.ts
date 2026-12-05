import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
}));

vi.mock("@/lib/storage", () => ({
  storage: { read: mocks.read },
}));

import { privateResumeFileUrl } from "@/lib/resume/storage-key";
import { verifyResumeUpload } from "./resume-upload";

describe("verifyResumeUpload", () => {
  beforeEach(() => {
    mocks.read.mockReset();
  });

  it("requires an existing canonical object and returns server-owned metadata", async () => {
    const bytes = Buffer.from("%PDF-1.7\nresume");
    mocks.read.mockResolvedValue(bytes);

    await expect(
      verifyResumeUpload({
        workspaceId: "workspace_1",
        key: "workspaces/workspace_1/resumes/upload/cv.pdf",
        fileName: "cv.pdf",
        fileType: "application/pdf",
        fileSize: bytes.byteLength,
      }),
    ).resolves.toEqual({
      key: "workspaces/workspace_1/resumes/upload/cv.pdf",
      fileUrl: privateResumeFileUrl(
        "workspaces/workspace_1/resumes/upload/cv.pdf",
      ),
      fileName: "cv.pdf",
      fileType: "application/pdf",
      fileSize: bytes.byteLength,
    });
  });

  it("rejects a missing object or forged metadata", async () => {
    mocks.read.mockRejectedValueOnce(new Error("not found"));
    await expect(
      verifyResumeUpload({
        workspaceId: "workspace_1",
        key: "workspaces/workspace_1/resumes/upload/cv.pdf",
      }),
    ).resolves.toBeNull();

    mocks.read.mockResolvedValueOnce(Buffer.from("%PDF-1.7\nresume"));
    await expect(
      verifyResumeUpload({
        workspaceId: "workspace_1",
        key: "workspaces/workspace_1/resumes/upload/cv.pdf",
        fileType: "application/msword",
        fileSize: 999,
      }),
    ).resolves.toBeNull();
  });

  it("rejects a key outside the workspace resume namespace", async () => {
    await expect(
      verifyResumeUpload({
        workspaceId: "workspace_1",
        key: "https://attacker.example/cv.pdf",
      }),
    ).resolves.toBeNull();
    expect(mocks.read).not.toHaveBeenCalled();
  });

  describe("zip packages", () => {
    const key = "workspaces/workspace_1/resumes/upload/cv.docx";
    const input = { workspaceId: "workspace_1", key, fileName: "cv.docx" };

    function zipWith(...names: string[]) {
      return Buffer.concat([
        Buffer.from("PK\u0003\u0004"),
        ...names.map((name) => Buffer.from(`\u0000\u0000${name}\u0000`, "latin1")),
      ]);
    }

    it("accepts a real Word package", async () => {
      mocks.read.mockResolvedValue(zipWith("[Content_Types].xml", "word/document.xml"));

      await expect(verifyResumeUpload(input)).resolves.toMatchObject({
        fileType:
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      });
    });

    it("rejects an arbitrary zip renamed to .docx", async () => {
      mocks.read.mockResolvedValue(zipWith("notes.txt", "photos/cat.png"));

      await expect(verifyResumeUpload(input)).resolves.toBeNull();
    });

    it("rejects an Office package that is not a Word document", async () => {
      mocks.read.mockResolvedValue(zipWith("[Content_Types].xml", "xl/workbook.xml"));

      await expect(verifyResumeUpload(input)).resolves.toBeNull();
    });
  });
});
