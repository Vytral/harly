import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * Token hygiene for the admin UI (DESIGN.md, "Colour and token hygiene" and
 * "Type"). Two levels:
 *
 * - Enforced now: the retired legacy colour aliases (pine, clay, sage, lime,
 *   rust, kraft, paper, ink, ink-soft) never come back, and content text never
 *   uses `text-quiet-mist` (it is for placeholders and disabled state).
 * - Reported, not yet enforced: raw Tailwind palette colours, arbitrary pixel
 *   font sizes outside the eight-size scale and `uppercase` labels. The screen-by-screen 0.6.0 work removes them;
 *   once it lands, flip `ENFORCE_REPORTED_RULES` to true and keep the allowlist
 *   for the places that genuinely need an exception.
 */
const ENFORCE_REPORTED_RULES = false;

const SRC = join(__dirname, "..", "..");

/**
 * Customer-branded and candidate-facing surfaces follow the workspace's own
 * theme (career page, public job board, embed widget, portal), so the admin
 * palette rules do not apply there.
 */
const OUT_OF_SCOPE = [
  /^app\/\(public\)\//,
  /^app\/\(portal\)\//,
  /^app\/embed\//,
  /^app\/sign\//,
  /^features\/career-page\//,
  /^features\/portal\//,
  /^features\/public-job\//,
  /^features\/legal\//,
  /^components\/career\//,
];

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry === "node_modules" || entry === ".next") continue;
      walk(full, out);
    } else if (/\.tsx?$/.test(entry) && !/\.test\.tsx?$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

const files = ["app", "components", "features", "lib"]
  .flatMap((dir) => walk(join(SRC, dir)))
  .map((file) => ({ rel: relative(SRC, file), source: readFileSync(file, "utf8") }));

const adminFiles = files.filter(({ rel }) => !OUT_OF_SCOPE.some((re) => re.test(rel)));

const UTILITY =
  "(?:bg|text|border|border-[trblxy]|ring|ring-offset|fill|stroke|from|to|via|outline|decoration|divide|placeholder|caret|accent|shadow)";

const LEGACY_ALIAS = new RegExp(
  `(?<![\\w-])${UTILITY}-(?:paper-raised|paper|kraft|ink-soft|ink|pine-strong|pine|sage|lime-ink|lime|clay|slate-info|rust)(?![\\w-])` +
    "|var\\(--(?:paper-raised|paper|kraft|ink-soft|ink|pine-strong|pine|sage|lime-ink|lime|clay|slate-info|rust|hairline-c|sage-ink-c)\\)",
);

const RAW_PALETTE = new RegExp(
  `(?<![\\w-])${UTILITY}-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\\d{2,3}(?![\\w-])`,
);

/** The scale: 11, 12, 13, 14, 15, 18, 28, 32 px (text-micro … text-hero). */
const SCALE_PX = new Set(["11", "12", "13", "14", "15", "18", "28", "32"]);
const ARBITRARY_TEXT_PX = /(?<![\w-])text-\[(\d+(?:\.\d+)?)px\]/g;

const UPPERCASE = /(?<![\w-])uppercase(?![\w-])/;
/** Bare `text-quiet-mist` (placeholders and disabled variants such as `placeholder:` are fine). */
const QUIET_MIST_TEXT = /(?<![\w:-])text-quiet-mist(?![\w/-])/;

function offendersFor(test: (source: string) => boolean, scope = adminFiles) {
  return scope.filter(({ source }) => test(source)).map(({ rel }) => rel);
}

function report(rule: string, offenders: string[]) {
  if (offenders.length === 0) return;
  // Reported until the screen streams finish; see ENFORCE_REPORTED_RULES.
  console.info(`[design-tokens] ${rule}: ${offenders.length} file(s)\n  ${offenders.join("\n  ")}`);
}

describe("design tokens", () => {
  it("never uses the retired legacy colour aliases", () => {
    const offenders = offendersFor((source) => LEGACY_ALIAS.test(source), files);
    expect(offenders).toEqual([]);
  });

  it("globals.css no longer defines the legacy aliases", () => {
    const css = readFileSync(join(SRC, "app", "globals.css"), "utf8");
    expect(css).not.toMatch(/--(?:pine|clay|sage|lime|rust|kraft|paper|ink|ink-soft|slate-info):/);
    expect(css).not.toMatch(/--color-(?:pine|clay|sage|lime|rust|kraft|paper|ink|ink-soft|slate-info):/);
  });

  describe("reported rules", () => {
    const rules: Array<[string, string[], boolean?]> = [
      ["raw Tailwind palette colour", offendersFor((source) => RAW_PALETTE.test(source))],
      [
        "pixel font size outside the type scale",
        offendersFor((source) =>
          [...source.matchAll(ARBITRARY_TEXT_PX)].some((match) => !SCALE_PX.has(match[1] ?? "")),
        ),
      ],
      [
        "uppercase label outside menus",
        offendersFor((source) => UPPERCASE.test(source)).filter((rel) => rel.startsWith("features/")),
      ],
      // Done in 0.6.0, so already enforced.
      ["text-quiet-mist on content (use text-faint-ink)", offendersFor((source) => QUIET_MIST_TEXT.test(source)), true],
    ];

    for (const [rule, offenders, enforced] of rules) {
      it(`reports: ${rule}`, () => {
        report(rule, offenders);
        if (ENFORCE_REPORTED_RULES || enforced) expect(offenders).toEqual([]);
      });
    }
  });
});
