import { readdirSync } from "node:fs";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { archiveName, planFiles, safeFileName } from "./files";
import { removeWorkingLinks } from "./links";
import { READ_BUDGET, READS_AT_ONCE, readAhead } from "./read-ahead";
import { archiveLink, htmlPage, renderFields } from "./render";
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
    const members = [
      { userId: "u-1", role: "recruiter", name: "Robin Example", email: "robin@example.test" },
      { userId: "u-2", role: "former", name: "Kim Departed", email: "kim@example.test" },
    ];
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

    it("treats a former member's name like anyone's", () => {
      const fields = { actorName: "Kim Departed", actorId: "u-2", path: "see workspaces/w1/resumes/a.pdf" };
      expect(scrubber(false)(fields)).toEqual({ actorName: "former 2", actorId: "former 2", path: "see [stored file]" });
      expect(scrubber(true)(fields)).toMatchObject({ actorName: "Kim Departed", actorId: "Kim Departed" });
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

const TOKEN = "Zk3_abcDEF-ghiJKL456mnoPQR789stuVWX012yzAB_";
const HOST = "https://jobs.example.test";

describe("working links in stored text", () => {
  const links = [
    `${HOST}/c/${TOKEN}`,
    `${HOST}/schedule/${TOKEN}.sig`,
    `${HOST}/join/${TOKEN}`,
    `${HOST}/login?invite=${TOKEN}`,
    `${HOST}/invite/${TOKEN}`,
    `${HOST}/api/webhooks/automations/wh_endpoint/${TOKEN}`,
    `${HOST}/portal/email-change/${TOKEN}`,
    `${HOST}/reset-password/${TOKEN}`,
    `${HOST}/preview/career/${TOKEN}`,
    `${HOST}/sign/${TOKEN}`,
    `/c/${TOKEN}`,
  ];
  const safelink = (link: string) =>
    `https://eur01.safelinks.protection.outlook.example/?url=${encodeURIComponent(link)}&data=05%7C02&reserved=0`;
  const forms: [string, (link: string) => string][] = [
    ["plain", (link) => link],
    ["in angle brackets", (link) => `<${link}>`],
    ["percent-encoded", (link) => encodeURIComponent(link)],
    ["double encoded", (link) => encodeURIComponent(encodeURIComponent(link))],
    ["behind Safe Links", safelink],
    ["behind Safe Links twice", (link) => safelink(safelink(link))],
    ["HTML entities", (link) => link.replaceAll("/", "&#x2F;")],
    ["escaped for JSON", (link) => link.replaceAll("/", "\\/")],
    ["quoted-printable", (link) => `${link.slice(0, link.length - 20)}=\n${link.slice(-20)}`],
    ["hard wrapped", (link) => `${link.slice(0, link.length - 18)}\r\n> ${link.slice(-18)}`],
  ];

  it.each(forms)("removes every kind of token link, %s", (_, form) => {
    for (const link of links) {
      // A relative address is only ever wrapped whole.
      if (link.startsWith("/") && /wrapped|printable/.test(_)) continue;
      const out = removeWorkingLinks(`Open ${form(link)} today.`);
      expect(out, link).toContain("[link removed]");
      for (const piece of [TOKEN, TOKEN.slice(0, 16), TOKEN.slice(-16)]) expect(out, `${link}: ${out}`).not.toContain(piece);
    }
  });

  it("removes a Proofpoint link it cannot decode", () => {
    const out = removeWorkingLinks("see https://urldefense.proofpoint.com/v2/url?u=https-3A__jobs_c_x&d=1 now");
    expect(out).toBe("see [link removed] now");
  });

  it("keeps ordinary text and links", () => {
    const text = "Read https://jobs.example.test/jobs/senior-product-engineer-berlin and\nhttps://example.test/a?page=2\nThanks, 100% sure.";
    expect(removeWorkingLinks(text)).toBe(text);
    expect(removeWorkingLinks(`${HOST}/join/${TOKEN}\nThanks`)).toBe("[link removed]\nThanks");
  });

  it("knows every route of the app that carries a token", () => {
    const app = path.resolve(process.cwd(), "src/app");
    const routes = (readdirSync(app, { recursive: true }) as string[])
      .map((file) => file.split(path.sep).join("/"))
      .filter((file) => /(^|\/)(page\.tsx|route\.tsx?)$/.test(file) && file.includes("["))
      .map((file) => "/" + file.replace(/\/?(page\.tsx|route\.tsx?)$/, "").split("/").filter((part) => !part.startsWith("(")).join("/"));
    expect(routes.length).toBeGreaterThan(40);
    // Dynamic routes whose parts are names and record ids, not credentials. A
    // new route with a token goes in CREDENTIAL_PATH_PREFIXES, not here.
    const notSecret = [
      /^\/(dashboard|settings|people)(\/|$)/,
      /^\/portal\/(applications|interviews|jobs)\//,
      /^\/(apply|board|jobs|legal)\//,
      /^\/uploads\//,
      /^\/api\/(v1|public|scim|documents|inbound-email|mailbox|offers|pdfjs|candidates|portal\/offers)\//,
      /^\/api\/auth\//,
      /^\/api\/webhooks\/(email|email-events)\//,
    ];
    const unknown = routes
      .filter((route) => !notSecret.some((pattern) => pattern.test(route)))
      .filter((route) => {
        const link = HOST + route.replace(/\[+\.*[^\]]*\]+/g, TOKEN);
        return removeWorkingLinks(link).includes(TOKEN);
      });
    expect(unknown).toEqual([]);
  });
});

describe("attached file names", () => {
  it("drops direction and control characters, and never shows a storage path", () => {
    expect(safeFileName("cv\u202Efdp.exe\u200B\u0007.pdf")).toBe("cvfdp.exe.pdf");
    expect(safeFileName("workspaces/abc/resumes/1f2e.pdf")).toBe("file.pdf");
    expect(safeFileName("/uploads/mailboxes/abc/x")).toBe("file");
  });

  it("writes anything that could run as text", () => {
    for (const name of ["page.html", "page.HTM", "drawing.svg", "data.xml", "p.xhtml", "run.js", "noextension"]) {
      expect(archiveName(name), name).toBe(`${name}.txt`);
    }
    for (const name of ["cv.pdf", "cv.docx", "photo.PNG", "notes.txt"]) expect(archiveName(name)).toBe(name);
  });
});

describe("the scrubber on the largest mail", () => {
  const scrub = createScrubber({
    members: [{ userId: "u-1", role: "recruiter", name: "Robin Example", email: "robin@example.test" }],
    includeNames: false,
    labelOf: () => "team",
    formerLabel: "former",
    candidate: { name: "Sam Sample", email: "sam@example.test" },
  });
  const MB = 1024 * 1024;
  const filled = (piece: string) => piece.repeat(Math.ceil(MB / piece.length)).slice(0, MB);

  it.each([
    ["an inline image", `data:image/png;base64,${filled("iVBORw0KGgo/AAANSUhEUg+AA")}`],
    ["many http", filled("http:")],
    ["many http with line breaks", filled("see http://x\n")],
    ["many %25", filled("%25")],
    ["many <", filled("<")],
    ["many token routes", filled("/c/")],
    ["many storage folders", filled("workspaces/")],
    ["one long word then a space", `${filled("a")} end`],
    ["many zero width characters", filled("x\u200B")],
    ["many wbr with spaces", filled("<wbr     ")],
    ["many equals signs", filled("token=ab&")],
    ["long quoted wrapped lines", filled(`https://example.test/${"a".repeat(10)}=\n> `)],
  ])("reads %s in under a second", (_, input) => {
    const started = performance.now();
    scrub({ textBody: input });
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it("removes a link split by characters nobody sees", () => {
    const token = "Zk3_abcDEF-ghiJKL456mnoPQR789stuVWX012yzAB_";
    for (const split of ["\u200B", "<wbr>", "\u00AD"]) {
      const out = removeWorkingLinks(`Open https://jobs.example.test/c/${token.slice(0, 12)}${split}${token.slice(12)} now`);
      expect(out).toBe("Open [link removed] now");
    }
    const emoji = "Family 👨\u200D👩\u200D👧 and https://example.test/jobs";
    expect(removeWorkingLinks(emoji)).toBe(emoji);
  });
});

describe("long and broken file names", () => {
  const archive = (name: string) => planFiles([{ entryId: "e", storageKey: "k", name, size: 1, section: "files" }])[0]!.path;

  it.each([
    ["an emoji at the cut", `${"a".repeat(79)}😀.pdf`],
    ["long names in another script", `${"履".repeat(120)}.pdf`],
    ["many emoji", `${"😀".repeat(90)}.docx`],
    ["half a character", "cv\uD83D.pdf"],
    ["dots everywhere", `${". ".repeat(100_000)}x.pdf`],
  ])("keeps %s usable", (_, name) => {
    const path = archive(name);
    expect(path).toBe(path.toWellFormed());
    expect(() => archiveLink(path, path)).not.toThrow();
    expect(new TextEncoder().encode(`${path.split("/").pop()}`).length).toBeLessThanOrEqual(255);
  });
});

describe("reading files a few at a time", () => {
  it("keeps the order, never more than four at once nor more than the budget", async () => {
    const sizes = [1, 1, 1, 1, 1, 1, READ_BUDGET * 2, 1, READ_BUDGET, 1, null, null, null];
    let running = 0;
    let held = 0;
    const seen: number[] = [];
    const peaks = { running: 0, held: 0 };
    for await (const [, value] of readAhead(
      sizes.map((size, index) => ({ size, index })),
      (item) => item.size,
      async (item) => {
        running += 1;
        held += item.size ?? READ_BUDGET / 2;
        peaks.running = Math.max(peaks.running, running);
        if (running > 1) peaks.held = Math.max(peaks.held, held);
        await new Promise((resolve) => setTimeout(resolve, (item.index * 7) % 5));
        running -= 1;
        held -= item.size ?? READ_BUDGET / 2;
        return item.index;
      },
    )) {
      seen.push(value);
    }
    expect(seen).toEqual(sizes.map((_, index) => index));
    expect(peaks.running).toBe(READS_AT_ONCE);
    expect(peaks.held).toBeLessThanOrEqual(READ_BUDGET);
  });
});
