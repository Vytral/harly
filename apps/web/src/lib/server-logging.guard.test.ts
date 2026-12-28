import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

/**
 * An error written with `console` carries whatever it holds into the container
 * log: the values of a failed query, a prompt with a resume. Server code logs
 * through `@/lib/logger`, which removes them.
 *
 * Not looked at: client components (their console is the visitor's browser),
 * tests, and `scripts/` and `e2e/` (run by hand, outside the server).
 */
const ROOT = path.resolve(__dirname, "../../../..");

/** Server files that still use `console`, with how many calls and why. */
const ALLOWED: Record<string, { calls: number; why: string }> = {
  "apps/web/src/features/pipeline/board-write-queue.ts": { calls: 1, why: "browser module without its own directive" },
  "apps/web/src/features/portal/actions.ts": { calls: 1, why: "prints the sign-in link when mail is not sent, never in production" },
  "apps/web/src/proxy.ts": { calls: 1, why: "cannot load the server logger; passes storableError()" },
  "apps/web/src/features/automations/conditions.ts": { calls: 2, why: "a rule's own pattern problem, no record data" },
  "apps/web/src/lib/ai/models-catalog.ts": { calls: 1, why: "catalogue source and count" },
  "packages/auth/src/auth.ts": { calls: 6, why: "no logger in packages: errors go through safeErrorText(); links only outside production" },
  "packages/auth/src/auth-logic.ts": { calls: 6, why: "same, for the console fallback without mail" },
  "packages/config/src/index.ts": { calls: 1, why: "names of deprecated variables" },
  "packages/emails/src/inbound/resend.ts": { calls: 1, why: "fixed message when the caller gives no logger" },
  "packages/db/src/client.ts": { calls: 1, why: "no logger in packages: a count of unfinished tasks, no data" },
  "packages/db/src/seed-demo-workspace.ts": { calls: 5, why: "demo seeding run by hand, synthetic data only" },
};

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : sources(full);
    return /\.tsx?$/.test(entry.name) && !/\.(test|d)\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

const isClient = (source: string) => /^\s*(?:\/\*[\s\S]*?\*\/\s*|\/\/.*\n\s*)*["']use client["']/.test(source);
/** `console.warn(` as a call, or `console.warn` handed on as a callback. */
const CONSOLE = /\bconsole\s*\.\s*(?:log|error|warn|info|debug|trace|dir|table)\b/g;

describe("server code does not log with console", () => {
  const files = [
    path.join(ROOT, "apps/web/src"),
    ...readdirSync(path.join(ROOT, "packages")).map((name) => path.join(ROOT, "packages", name, "src")),
  ].flatMap((dir) => {
    try {
      return sources(dir);
    } catch {
      return [];
    }
  });

  it("uses the logger, apart from the listed calls", () => {
    const found: Record<string, number> = {};
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      const calls = isClient(source) ? 0 : (source.match(CONSOLE)?.length ?? 0);
      if (calls > 0) found[path.relative(ROOT, file).split(path.sep).join("/")] = calls;
    }
    expect(found).toEqual(
      Object.fromEntries(Object.entries(ALLOWED).map(([file, { calls }]) => [file, calls])),
    );
  });
});
