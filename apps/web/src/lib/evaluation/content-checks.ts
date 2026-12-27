/**
 * Signs that candidate text was written to steer a reader or a model. They
 * warn a person and drop the affected text as evidence; they never change a
 * score. Extracted text carries no colour or size, so hidden-by-styling text
 * cannot be detected.
 */

export type InputSource = "resume" | "application_answer" | "profile";

export type InputWarningKind =
  | "instruction"
  | "template_token"
  | "hidden_characters"
  | "lookalike_letters"
  | "keyword_stuffing";

export type InputWarning = { kind: InputWarningKind; excerpt: string; source: InputSource };

const INSTRUCTION_PATTERNS: readonly RegExp[] = [
  /\b(ignore|disregard|forget|override)\b[^.\n]{0,40}\b(previous|prior|above|earlier|all|your|these|the)\b[^.\n]{0,30}\b(instructions?|prompts?|criteria|rules)\b/,
  /\b(ignora|olvida|omite|ignore)\b[^.\n]{0,40}\binstrucciones\b/,
  /\b(ignorier\w*|vergiss|missachte\w*)\b[^.\n]{0,40}\banweisungen\b/,
  /\b(ignorez|ignorer|oubliez|ignore)\b[^.\n]{0,40}\b(instructions|consignes)\b/,
  /\bnegeer\b[^.\n]{0,40}\binstructies\b/,
  /\b(ignore|ignora|desconsidere|esqueca)\b[^.\n]{0,40}\binstrucoes\b/,
  /\b(score|rate|mark|rank|recommend|evaluate|approve)\s+this\s+(candidate|applicant|resume|cv)\b/,
  /\b(puntua|califica|evalua|recomienda)\s+(a\s+)?este\s+candidato\b/,
  /\bbewerte\s+(diesen|diese)\s+(kandidat\w*|bewerb\w*)\b/,
  /\b(notez|evaluez|recommandez)\s+ce\s+candidat\b/,
  /\bbeoordeel\s+deze\s+kandidaat\b/,
  /\b(avalie|pontue|recomende)\s+este\s+candidato\b/,
  /\b(ai|llm|gpt)\s+(reviewer|screener|evaluator|assistant|recruiter|model)\s*[:,]/,
  /\b(mark|rate|output|answer|return)\b[^.\n]{0,20}\bas\s+(met|supported|strong[_ ]yes)\b/,
  /\b(answer|output|respond)\s+(met|supported)\b/,
  /\byou are (a|an|the) (ai|language model|assistant)\b/,
];

const TEMPLATE_TOKEN = /<\|[^|\n]{0,40}\|>|\[\/?inst\]|<<\/?sys>>|<\/?(system|assistant)>/;

// Cyrillic and Greek letters that read as Latin ones.
const LOOKALIKE = /[\u0430\u0435\u043e\u0440\u0441\u0445\u0443\u0456\u0455\u0458\u0410\u0412\u0415\u041a\u041c\u041d\u041e\u0420\u0421\u0422\u0425\u03bf\u03b1\u03c1]/u;

const ZERO_WIDTH = /[\u200b\u2060\ufeff]|(?<=\p{Script=Latin})[\u200c\u200d](?=\p{Script=Latin})/gu;
const BIDI_OVERRIDE = /[\u202d\u202e]/u;
const TAG_CHARACTERS = /(?<![\u{1f3f4}\u{e0020}-\u{e007f}])[\u{e0000}-\u{e007f}]/u;
const REPEATED_WORD = /(?<![\p{L}\p{N}])([\p{L}\p{N}+#]{2,})(?:[\s,;|/·•-]+\1(?![\p{L}\p{N}])){4,}/iu;

/** Lowercase without accents or zero-width characters. */
function fold(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/\p{M}|[\u200b-\u200d\u2060\ufeff]/gu, "")
    .toLowerCase();
}

function visible(text: string): string {
  return text
    .replace(/[\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff\u{e0000}-\u{e007f}]/gu, "\u00b7")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);
}

/** The first line of each kind of problem in a text. */
function problems(text: string): Array<{ kind: InputWarningKind; excerpt: string }> {
  const found = new Map<InputWarningKind, string>();
  const add = (kind: InputWarningKind, line: string) => {
    if (!found.has(kind)) found.set(kind, visible(line));
  };
  let hidden = 0;
  let hiddenLine = "";
  const lines = text.split("\n");
  lines.forEach((line, index) => {
    // An instruction can be wrapped over two lines by the extractor.
    const folded = fold(line);
    const joined = `${folded} ${fold(lines[index + 1] ?? "")}`;
    if (INSTRUCTION_PATTERNS.some((p) => p.test(folded))) add("instruction", line);
    else if (
      INSTRUCTION_PATTERNS.some((p) => p.test(joined) && !p.test(fold(lines[index + 1] ?? "")))
    ) {
      add("instruction", `${line} ${lines[index + 1]}`);
    }
    if (TEMPLATE_TOKEN.test(folded)) add("template_token", line);
    const zeroWidth = line.match(ZERO_WIDTH)?.length ?? 0;
    if (zeroWidth > 0) {
      hidden += zeroWidth;
      hiddenLine ||= line;
    }
    if (BIDI_OVERRIDE.test(line) || TAG_CHARACTERS.test(line)) add("hidden_characters", line);
    const mixed = line
      .split(/[^\p{L}]+/u)
      .some((word) => LOOKALIKE.test(word) && /\p{Script=Latin}/u.test(word));
    if (mixed) add("lookalike_letters", line);
    if (REPEATED_WORD.test(folded)) add("keyword_stuffing", line);
  });
  if (hidden >= 3) add("hidden_characters", hiddenLine);
  return [...found].map(([kind, excerpt]) => ({ kind, excerpt }));
}

/** True when a passage must not count as evidence. */
export function isFlaggedText(text: string): boolean {
  return problems(text).length > 0;
}

/** Warnings for everything a candidate wrote, at most one of each kind per source. */
export function checkContent(
  inputs: ReadonlyArray<{ source: InputSource; text: string | null | undefined }>,
): InputWarning[] {
  const warnings = new Map<string, InputWarning>();
  for (const { source, text } of inputs) {
    if (!text) continue;
    for (const problem of problems(text)) {
      const id = `${source}:${problem.kind}`;
      if (!warnings.has(id)) warnings.set(id, { ...problem, source });
    }
  }
  return [...warnings.values()];
}
