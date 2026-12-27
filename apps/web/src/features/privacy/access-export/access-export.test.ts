import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { planFiles } from "./files";
import { htmlPage, renderFields } from "./render";
import { readZip } from "./read-zip.test-support";
import { createScrubber } from "./scrub";
import { crc32, zipWriter } from "./zip";

const text = (value: string) => new TextEncoder().encode(value);

describe("access export archive", () => {
  it("computes the standard CRC-32", () => {
    expect(crc32(text("123456789"))).toBe(0xcbf43926);
  });

  it("writes an archive whose directory leads to every entry", () => {
    const zip = zipWriter(new Date("2026-05-04T10:00:00Z"));
    const chunks = [...zip.entry("a.txt", text("one")), ...zip.entry("files/ñ.txt", text("two")), ...zip.end()];
    const entries = readZip(Buffer.concat(chunks));
    expect([...entries].map(([name, data]) => [name, new TextDecoder().decode(data)])).toEqual([
      ["a.txt", "one"],
      ["files/ñ.txt", "two"],
    ]);
  });

  it("splits files into parts and lets a large one go alone", () => {
    const file = (size: number, name = "a.pdf") => ({ entryId: "e", storageKey: `k${size}${name}`, name, size, section: "files" });
    const planned = planFiles([file(6), file(3), file(20), file(1)], { bytes: 10, files: 10 });
    expect(planned.map((item) => item.part)).toEqual([1, 1, 2, 3]);
    expect(planFiles([file(1), file(1), file(1)], { bytes: 100, files: 2 }).map((item) => item.part)).toEqual([1, 1, 2]);
  });

  it("never lets a file name leave its folder", () => {
    const [planned] = planFiles([{ entryId: "e", storageKey: "k", name: "../../etc/passwd", size: 1, section: "files" }]);
    expect(planned!.path).toMatch(/^files\/files\/1-[^/]+$/);
    expect(planned!.path).not.toContain("..-");
  });

  it("labels a member's id by their part", () => {
    const body = renderFields({ authorId: "a", decidedById: "b", applicationId: "c" });
    expect(body).toContain("<dt>Author</dt>");
    expect(body).toContain("<dt>Decided by</dt>");
    expect(body).toContain("<dt>Application id</dt>");
  });

  it("escapes everything in the readable document", () => {
    const body = renderFields({ note: "<script>alert(1)</script>", '"><img>': ["<b>"] });
    expect(body).not.toContain("<script>");
    expect(body).not.toContain("<img");
    expect(body).not.toContain("<b>");
    expect(htmlPage({ lang: "en", title: "</title><script>", body: "" })).not.toContain("<script>");
  });

  describe("what is handed over", () => {
    const members = [{ userId: "u-1", role: "recruiter", name: "Robin Example", email: "robin@example.test" }];
    const scrubber = (includeNames: boolean) =>
      createScrubber({
        members,
        includeNames,
        labelOf: (member, number) => `${member.role} ${number}`,
        formerLabel: "Former",
        candidate: { name: "Sam Sample", email: "sam@example.test" },
      });

    it("names team members by role unless asked", () => {
      const fields = { authorId: "u-1", ownerId: "gone", body: "Ask Robin Example (robin@example.test).", list: ["u-1"] };
      expect(scrubber(false)(fields)).toEqual({
        authorId: "recruiter 1",
        ownerId: "Former",
        body: "Ask recruiter 1 (recruiter 1).",
        list: ["recruiter 1"],
      });
      expect(scrubber(true)(fields)).toMatchObject({ authorId: "Robin Example", body: fields.body });
    });

    it("drops storage places, secrets and working links, at any depth", () => {
      const token = "A".repeat(43);
      const out = scrubber(false)({
        snapshot: { resumeUrl: "/uploads/x", tokenHash: "h", kept: 1 },
        textBody: `Open https://harly.example.test/c/${token} or /schedule/${token}.abc and ?token=${token}&x=1`,
        at: new Date("2026-01-02T00:00:00Z"),
      });
      expect(out.snapshot).toEqual({ kept: 1 });
      expect(JSON.stringify(out)).not.toContain(token);
      expect(out.at).toBe("2026-01-02T00:00:00.000Z");
    });
  });
});
