import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { deflateSync } from "node:zlib";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const marks = vi.hoisted(() => new Map<string, number>());

vi.mock("@/lib/reader/marks", () => ({
  MAX_ATTEMPTS: 2,
  readingMark: (task: string, buffer: Buffer) => {
    const key = `${task}:${buffer.length}:${buffer.subarray(-64).toString("hex")}`;
    return {
      begin: async () => {
        marks.set(key, (marks.get(key) ?? 0) + 1);
        return marks.get(key)!;
      },
      clear: async () => void marks.delete(key),
      condemn: async () => void marks.set(key, 2),
    };
  },
}));

import { buildResumeDocx, buildResumePdf, FIXTURE_RESUME_LINES } from "@/lib/resume/__fixtures__/build-resume-files";
import { READER_LIMITS, readInReader } from "@/lib/reader/run";

const folder = mkdtempSync(path.join(tmpdir(), "harly-reader-"));
const built = path.join(process.cwd(), "reader", "reader.mjs");
const limits = { ...READER_LIMITS };

/** A stand-in reader that runs `body` for each file. */
function script(body: string) {
  const file = path.join(folder, `${Math.random().toString(36).slice(2)}.mjs`);
  writeFileSync(file, `process.once("message", async (message) => { ${body} });\nprocess.send({ ready: true });`);
  return file;
}
const answer = (value: string) => `process.send({ ok: true, value: ${value} }, () => process.exit(0));`;

/** A one-page PDF whose content stream is compressed twice over. */
function widePdf(megabytes: number) {
  const stream = deflateSync(deflateSync(Buffer.alloc(megabytes * 1024 * 1024, 0x20), { level: 9 }), { level: 9 });
  const objects = [
    Buffer.from("<< /Type /Catalog /Pages 2 0 R >>"),
    Buffer.from("<< /Type /Pages /Kids [3 0 R] /Count 1 >>"),
    Buffer.from("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << >> >>"),
    Buffer.concat([
      Buffer.from(`<< /Length ${stream.length} /Filter [/FlateDecode /FlateDecode] >>\nstream\n`),
      stream,
      Buffer.from("\nendstream"),
    ]),
  ];
  const parts: Buffer[] = [Buffer.from("%PDF-1.7\n")];
  const offsets: number[] = [];
  let at = parts[0]!.length;
  objects.forEach((body, i) => {
    offsets.push(at);
    const object = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), body, Buffer.from("\nendobj\n")]);
    parts.push(object);
    at += object.length;
  });
  const table = offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
  parts.push(Buffer.from(`xref\n0 5\n0000000000 65535 f \n${table}trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${at}\n%%EOF\n`));
  return Buffer.concat(parts);
}

beforeAll(() => {
  execFileSync("node", ["scripts/build-reader.mjs"]);
}, 120_000);
afterEach(() => {
  Object.assign(READER_LIMITS, limits);
  vi.unstubAllEnvs();
  marks.clear();
});
afterAll(() => rmSync(folder, { recursive: true, force: true }));

describe("the reader process", () => {
  it("reads ordinary files", { timeout: 30_000 }, async () => {
    READER_LIMITS.script = built;
    for (const [task, file] of [
      ["pdf-text", await buildResumePdf()],
      ["docx-text", buildResumeDocx()],
    ] as const) {
      const text = await readInReader(task, file);
      expect(text).toContain(FIXTURE_RESUME_LINES[0]!);
    }
    await expect(readInReader("pdf-photo", await buildResumePdf())).resolves.toEqual([]);
    await expect(readInReader("pdf-check", await buildResumePdf())).resolves.toBe(1);
    expect(marks.size).toBe(0);
  });

  it("stops a file that takes too much memory, and does not read it again", { timeout: 60_000 }, async () => {
    READER_LIMITS.script = built;
    const file = widePdf(1024);
    await expect(readInReader("pdf-text", file)).rejects.toThrow("memory and time");
    // A reader that would answer, if one were started.
    READER_LIMITS.script = script(answer('"read"'));
    await expect(readInReader("pdf-text", file)).rejects.toThrow("memory and time");
  });

  it("gives a reading that ran out of time one more try", { timeout: 30_000 }, async () => {
    READER_LIMITS.timeMs = 500;
    READER_LIMITS.script = script("for (;;) {}");
    const file = Buffer.from("slow");
    await expect(readInReader("pdf-text", file)).rejects.toMatchObject({ retryLater: true });
    await expect(readInReader("pdf-text", file)).rejects.toMatchObject({ retryLater: false });
    await expect(readInReader("pdf-text", file)).rejects.toMatchObject({ retryLater: false });
    expect([...marks.values()]).toEqual([3]);
  });

  it("does not try again a file the reader died on", { timeout: 30_000 }, async () => {
    READER_LIMITS.script = script("process.abort();");
    await expect(readInReader("pdf-text", Buffer.from("dies"))).rejects.toMatchObject({ retryLater: false });
    expect([...marks.values()]).toEqual([2]);
  });

  it("gives a check of a contract longer, and never condemns it for time", { timeout: 30_000 }, async () => {
    READER_LIMITS.timeMs = 100;
    READER_LIMITS.checkTimeMs = 5_000;
    READER_LIMITS.script = script(`await new Promise((done) => setTimeout(done, 500)); ${answer("null")}`);
    await expect(readInReader("pdf-check", Buffer.from("large"))).resolves.toBeNull();

    READER_LIMITS.checkTimeMs = 100;
    for (let i = 0; i < 4; i += 1) {
      await expect(readInReader("pdf-check", Buffer.from("large"))).rejects.toThrow("memory and time");
    }
    expect(marks.size).toBe(0);
  });

  it("gives the process none of the app's environment", async () => {
    vi.stubEnv("BETTER_AUTH_SECRET", "not-for-the-reader");
    vi.stubEnv("DATABASE_URL", "postgresql://nobody@example.invalid/none");
    READER_LIMITS.script = script(answer("Object.keys(process.env)"));
    const names = (await readInReader("pdf-text", Buffer.from("env"))) as unknown as string[];
    expect(names).not.toContain("BETTER_AUTH_SECRET");
    expect(names).not.toContain("DATABASE_URL");
    expect(names).toContain("NODE_ENV");
  });

  it("reads one file at a time and keeps the wait short", { timeout: 30_000 }, async () => {
    READER_LIMITS.waiting = 2;
    const times = "await new Promise((done) => setTimeout(done, 200)); ";
    READER_LIMITS.script = script(`const from = Date.now(); ${times}${answer("[from, Date.now()]")}`);
    const results = await Promise.allSettled(
      [1, 2, 3, 4].map((n) => readInReader("pdf-text", Buffer.from(`file ${n}`))),
    );
    const spans = results.flatMap((r) => (r.status === "fulfilled" ? [r.value as unknown as number[]] : []));
    expect(spans).toHaveLength(3);
    expect(results[3]).toMatchObject({ status: "rejected", reason: { retryLater: true, busy: true } });
    spans.sort((a, b) => a[0]! - b[0]!);
    expect(spans[1]![0]).toBeGreaterThanOrEqual(spans[0]![1]!);
    expect(spans[2]![0]).toBeGreaterThanOrEqual(spans[1]![1]!);
  });

  it("does not read at all in production when it is missing", async () => {
    READER_LIMITS.script = path.join(folder, "absent.mjs");
    vi.stubEnv("NODE_ENV", "production");
    await expect(readInReader("pdf-text", Buffer.from("x"))).rejects.toThrow("not available");
  });
});
