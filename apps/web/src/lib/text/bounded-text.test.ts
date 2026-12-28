import { describe, expect, it, vi } from "vitest";

vi.mock("@harly/db", () => ({ db: {} }));

import { extractResumeAutofillFields } from "@/features/applications/resume-autofill";
import { redactText, REDACTED_PLACEHOLDER } from "@/features/candidates/anonymize";
import { summarizeResumeText } from "@/features/candidates/resume-details";
import { redactToolResult } from "@/lib/ai/agent/tool-result-redaction";
import { normalizeFingerprintBody } from "@/lib/mail/canonical";
import { htmlToPlainText, MAX_HTML_CHARS } from "@/lib/mail/html-text";
import {
  addressSpans,
  ASCII_ADDRESS,
  replaceSpans,
  spelledAddressSpans,
  UNICODE_ADDRESS,
} from "@/lib/text/email-spans";

/** The patterns in use before; the results on any input must stay the same. */
const OLD_EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}/gu;
const OLD_SPELLED =
  /[\p{L}\p{N}._%+-]+\s*(?:\[at\]|\(at\))\s*[\p{L}\p{N}-]+(?:\s*(?:\[dot\]|\(dot\)|\bdot\b|\.)\s*[\p{L}\p{N}-]+)+/giu;
const OLD_ASCII = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

/** Repeatable pseudo-random numbers. */
function numbers(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (state * 48271) % 2147483647;
    return state % below;
  };
}

function samples(count: number): string[] {
  const next = numbers(20260101);
  const pieces = [
    "ada", "lovelace", "José", "Zoë", "müller", "иван", "山田", "𝒶𝒷", "o", "1", "42", ".", ".", "-", "_", "%", "+",
    "@", "@", " ", " ", "\n", "[at]", "(at)", "(AT)", "[dot]", "(dot)", " dot ", "dot", "com", "org", "co", "uk",
    "example", "exämple", "испытание", "<", ">", "\"", ",", ";", ":", "|", "é", "\u0301", "a".repeat(70), "x.".repeat(40),
  ];
  return Array.from({ length: count }, () =>
    Array.from({ length: 1 + next(24) }, () => pieces[next(pieces.length)]).join(""),
  );
}

const ADDRESSES = [
  "ada@example.com",
  "Ada.Lovelace+jobs@sub.example.co.uk",
  "josé.pérez@exämple.es",
  "иван@пример.испытание",
  "山田.taro@例え.テスト",
  `${"long.".repeat(60)}name@${"deep.".repeat(80)}example.org`,
  "a@b.cd.ef@gh.ij",
  "@nobody.com",
  "trailing@example.com.",
  "ada [at] example [dot] com",
  "ada(at)example.com",
  "ada (at) example dot co dot uk",
];

const under = async (limit: number, work: () => unknown) => {
  const started = performance.now();
  await work();
  expect(performance.now() - started).toBeLessThan(limit);
};

describe("email addresses", () => {
  const inputs = [
    ...ADDRESSES,
    ...ADDRESSES.map((address) => `Contact: ${address}; or ${address}, thanks`),
    ADDRESSES.join(" "),
    ADDRESSES.join(""),
    ...samples(20_000),
  ];

  it("finds exactly what the single pattern found", { timeout: 60_000 }, () => {
    for (const input of inputs) {
      for (const [shape, old] of [
        [UNICODE_ADDRESS, OLD_EMAIL],
        [ASCII_ADDRESS, OLD_ASCII],
      ] as const) {
        const found = [...addressSpans(input, shape)].map(([start, end]) => input.slice(start, end));
        expect(found, JSON.stringify(input)).toEqual(input.match(old) ?? []);
      }
      expect(replaceSpans(input, spelledAddressSpans(input), "•"), JSON.stringify(input)).toBe(
        input.replace(OLD_SPELLED, "•"),
      );
    }
  });

  it("still hides every address in a redacted text", () => {
    for (const address of ADDRESSES.slice(0, 6)) {
      expect(redactText(`Write to ${address} today`, {})).toBe(`Write to ${REDACTED_PLACEHOLDER} today`);
    }
  });
});

describe("long input is read in linear time", () => {
  const runs = [
    "a".repeat(200_000),
    "a.".repeat(100_000),
    `${"a".repeat(100_000)}@${"b".repeat(100_000)}`,
    "a@a.".repeat(50_000),
    `${"a".repeat(100_000)} [at] ${"b".repeat(100_000)}`,
  ];

  it("autofill", async () => {
    for (const text of runs) await under(1_000, () => extractResumeAutofillFields({ fileName: "cv.pdf", text }));
  });

  it("the summary of a resume", async () => {
    for (const text of runs) await under(1_000, () => summarizeResumeText(text));
    expect(summarizeResumeText(`ada@example.com ${"x".repeat(80)}\n\n${"Built tools. ".repeat(8)}`)).toBe(
      "Built tools. ".repeat(8).trim(),
    );
  });

  it("redaction", async () => {
    for (const text of runs) await under(1_000, () => redactText(text, { firstName: "Ada", lastName: "Lovelace" }));
  });

  it("tool results for the assistant", async () => {
    for (const value of [...runs, `${"a ".repeat(100_000)}<`, "<a@".repeat(60_000)]) {
      await under(1_000, () =>
        redactToolResult("search", { subject: "s", from: value }, {
          anonymize: true,
          conversationKey: "c",
          resolveCandidateReferences: async () => ({
            candidates: [],
            candidateIdByEmail: new Map(),
            candidateIdByApplicationId: new Map(),
            candidateIdByInterviewId: new Map(),
          }),
        }),
      );
    }
  });

  it("HTML mail", async () => {
    for (const unit of [" ", "\t", "<", "<a ", "<style", "<script>", "<br ", "</p"]) {
      await under(1_000, () => htmlToPlainText(unit.repeat(Math.ceil(MAX_HTML_CHARS / unit.length))));
    }
  });

  it("message fingerprints", async () => {
    await under(1_000, () => normalizeFingerprintBody(`${" ".repeat(500_000)}x\n`.repeat(3)));
  });
});

describe("HTML mail keeps its text", () => {
  /** The conversion in use before. */
  const before = (html: string) =>
    html
      .replace(/<(style|script)[^>]*>[\s\S]*?<\/\1>/gi, "")
      .replace(/<\/(p|div|h[1-6]|li|blockquote|tr)>/gi, "\n")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<[^>]+>/g, "")
      .replace(/&nbsp;/g, " ")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, "&")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();

  it("keeps the text after a large picture written into the HTML", () => {
    const picture = `<img src="data:image/png;base64,${"iVBORw0KGgo".repeat(200_000)}">`;
    expect(htmlToPlainText(`${picture}<p>One sentence.</p>`)).toBe("One sentence.");
    expect(htmlToPlainText(`<style>b{background:url(data:image/png;base64,${"A".repeat(MAX_HTML_CHARS)})}</style><p>After.</p>`)).toBe(
      "After.",
    );
  });

  it("converts as before", { timeout: 60_000 }, () => {
    const next = numbers(7);
    const pieces = [
      "Hello", " ", " ", "\t", "\n", "&nbsp;", "&amp;", "&lt;b&gt;", "<p>", "</p>", "<div class=\"a\">", "</div>",
      "<br>", "<BR />", "<style>p{color:red}</style>", "<STYLE type=\"text/css\">", "</style>", "<script>", "</SCRIPT>",
      "<styles>", "<<", ">", "<>", "<a href='x'>", "</a>", "<li>", "</li>", "2 < 3", "<!-- note -->",
    ];
    for (let i = 0; i < 20_000; i += 1) {
      const html = Array.from({ length: 1 + next(20) }, () => pieces[next(pieces.length)]).join("");
      expect(htmlToPlainText(html), JSON.stringify(html)).toBe(before(html));
    }
  });
});
