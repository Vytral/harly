import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

/**
 * Private criteria reach a surface only by being read from the evaluation
 * tables. Both lists below are taken from the source tree, so a new reader, or a
 * new candidate-facing file that can reach one, fails here until someone decides
 * how it is covered (`secrecy.integration.test.ts` searches the real outputs).
 */
const SRC = path.resolve(__dirname, "../..");
const TABLES = /\b(aiEvaluations|aiEvaluationRevisions|evaluationCriteria|evaluationCriterionResults|interviewKits)\b/;
const DB_IMPORT = /import\s*(?:type\s*)?\{[^}]*\}\s*from\s*"@harly\/db"|\{[^}]*\}\s*=\s*await import\("@harly\/db"\)/g;

/** Every module that reads them, and what keeps its output safe. */
const READERS: Record<string, string> = {
  "features/automations/conditions.ts": "blanks text for `outside`",
  "features/candidates/actions.ts": "email draft: blanks text for `outside`",
  "features/candidates/data.ts": "blanks text for members without jobs:view",
  "features/candidates/lifecycle/evaluations.ts": "moves rows; export text is blanked, labels and results kept (12a)",
  "features/candidates/retention.ts": "deletes rows, returns nothing",
  "features/evaluations/reviews.ts": "writes reviews; refuses a member who cannot read the criteria",
  "features/evaluations/run-estimate.ts": "criterion text is only measured; returns counts",
  "features/evaluations/api-view.ts": "REST evaluation: blind feedback, private criteria by the member and the key's jobs:read",
  "features/evaluations/compare/data.ts": "applies scope, blind feedback, private criteria and masking itself; team only",
  "features/evaluations/merge-material.ts": "copies an evaluation into its own history; returns a count",
  "features/evaluations/score-facts.ts": "scores, coverage and verdict weights only, no text",
  "features/evaluations/view.ts": "evidence view: no criteria for members without jobs:view",
  "features/jobs/duplicate.ts": "copies kits to a new job unchanged, for jobs:create with access to the original",
  "features/interview-kits/pin.ts": "staff only: the version a kit was written against",
  "features/interview-kits/service.ts": "kit editor needs jobs:view; an interview's kit filters private text",
  "features/evaluations/criteria.ts": "editor: needs jobs:view or jobs:edit on the job",
  "features/evaluations/editor/data.ts": "scores only, for jobs:edit with candidates:view",
  "features/evaluations/private-text.ts": "searches assistant text for them, answers only yes or no",
  "features/evaluations/published-criteria.ts": "public view drops private fields and disqualifiers",
  "features/evaluations/service.ts": "writes evaluations; criteria go to the scoring engines",
  "features/evaluations/shareable-text.ts": "the guard itself",
  "features/pipeline/data.ts": "job totals only: counts per recommendation",
  "features/pipeline/pages.ts": "blanks text for members without jobs:view",
  "features/pipeline/ranking.ts": "blanks text for members without jobs:view",
  "features/pool/data.ts": "scores only",
  "features/privacy/access-export/prepare.ts": "ids only, to flag entries for a member who must hold jobs:view",
  "features/review-session/card.ts": "blanks text for members without jobs:view",
  "features/sample-data/service.ts": "writes and deletes demo rows",
  "features/reports/evaluation/data.ts": "counts only; private criteria left out without jobs:view",
  "lib/ai/agent/tools.ts": "blanks text for members without jobs:view",
  "lib/ai/agent/write-actions.ts": "blanks text for members without jobs:view",
  "lib/mcp/tools/candidates/queries.ts": "blanks text for members without jobs:view",
};

/** Everything a candidate or an outsider touches, or that writes to them. */
const OUTWARD = [
  "app/(portal)",
  "app/(public)",
  "app/api/public",
  "app/api/portal",
  "app/api/v1",
  "app/embed",
  "app/sign",
  "app/sitemap.ts",
  "features/career-page",
  "features/portal",
  "lib/email",
  "server/notify",
  "server/webhooks",
];

/** Readers an outward file may reach, and why that is safe. */
const REACHABLE = new Set([
  // Applying and signing run the pipeline and automations; no text comes back.
  "features/automations/conditions.ts",
  "features/evaluations/service.ts",
  // Recomputes a reviewed score inside the pipeline: numbers only.
  "features/evaluations/score-facts.ts",
  "features/evaluations/shareable-text.ts",
  // The portal export reads through the lifecycle registry.
  "features/candidates/lifecycle/evaluations.ts",
  // REST reads of one application's evaluation, as its screen shows it to the key's creator.
  "features/evaluations/api-view.ts",
  "features/evaluations/view.ts",
  // The REST criteria routes, for secret keys with access to the job.
  "features/evaluations/criteria.ts",
  "features/evaluations/published-criteria.ts",
  // Automation team notices ask it whether a text repeats a private criterion: yes or no, to staff.
  "features/evaluations/private-text.ts",
]);

function walk(target: string): string[] {
  if (/\.tsx?$/.test(target)) return [target];
  return readdirSync(target, { withFileTypes: true }).flatMap((entry) => {
    const child = path.join(target, entry.name);
    return entry.isDirectory() ? walk(child) : /\.tsx?$/.test(entry.name) ? [child] : [];
  });
}

const relative = (file: string) => path.relative(SRC, file).split(path.sep).join("/");
const files = walk(SRC)
  .map(relative)
  .filter((file) => !/\.test\.tsx?$/.test(file) && !file.startsWith("test-support/"));
const known = new Set(files);
const source = new Map(files.map((file) => [file, readFileSync(path.join(SRC, file), "utf8")]));

function resolve(from: string, spec: string): string | undefined {
  const base = spec.startsWith("@/")
    ? spec.slice(2)
    : spec.startsWith(".")
      ? path.posix.join(path.posix.dirname(from), spec)
      : null;
  if (base === null) return undefined;
  return [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`].find((file) => known.has(file));
}

function imports(file: string): string[] {
  const code = source.get(file)!.replace(/^\s*(import|export)\s+type\s[^;]*?from\s+"[^"]+";/gm, "");
  return [...code.matchAll(/(?:from\s+|import\(\s*|^import\s+)"([^"]+)"/gm)].flatMap(
    (match) => resolve(file, match[1]!) ?? [],
  );
}

const readers = files.filter((file) => (source.get(file)!.match(DB_IMPORT) ?? []).some((found) => TABLES.test(found)));

describe("surfaces that could carry private criteria", () => {
  it("lists every module that reads evaluations or criteria", () => {
    expect(readers.sort()).toEqual(Object.keys(READERS).sort());
  });

  it("lets no candidate-facing or outside file reach another reader", () => {
    const roots = OUTWARD.flatMap((entry) => {
      expect(existsSync(path.join(SRC, entry)), entry).toBe(true);
      return walk(path.join(SRC, entry)).map(relative);
    }).filter((file) => known.has(file));
    expect(roots.length).toBeGreaterThan(150);

    const reachedFrom = new Map<string, string | null>(roots.map((file) => [file, null]));
    const queue = [...roots];
    while (queue.length > 0) {
      const file = queue.shift()!;
      for (const next of imports(file)) {
        if (!reachedFrom.has(next)) {
          reachedFrom.set(next, file);
          queue.push(next);
        }
      }
    }
    const trail = (file: string): string => {
      const parent = reachedFrom.get(file);
      return parent ? `${trail(parent)} -> ${file}` : file;
    };
    expect(readers.filter((file) => reachedFrom.has(file) && !REACHABLE.has(file)).map(trail)).toEqual([]);
  });
});
