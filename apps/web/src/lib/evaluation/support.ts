/**
 * Does a quote support the verdict it was given for? Finding the quote in the
 * material only shows it exists. In six languages (en, es, de, fr, nl, pt)
 * these rules reject what the wording itself rules out and confirm only bare
 * facts: a list entry, a short line with the duration or level asked, a yes or
 * no. A sentence that merely mentions the subject is `unverifiable`, left to the
 * second check or a person: there are too many ways to deny or wish it. Pure.
 */
import { findDateRange, resolveDateContext } from "./ats-parser";
import { isFlaggedText, type InputSource } from "./content-checks";
import type { Verdict, VerdictStatus } from "./projection";
import { resolveSkillConcept } from "./taxonomy/skill-concepts";
import type { CriterionType } from "./types";

export type SupportOutcome = "supported" | "contradicted" | "unsupported" | "unverifiable";

export const SUPPORT_REASONS = [
  // supported
  "states_criterion",
  "meets_minimum",
  "shows_shortfall",
  "second_check_agrees",
  "engine_match",
  // contradicted
  "negated",
  "below_minimum",
  "second_check_contradicts",
  // unsupported
  "hypothetical",
  "third_party",
  "job_posting_text",
  "too_short",
  "reused_quote",
  "flagged_content",
  "duration_not_shown",
  "level_not_stated",
  "subject_not_mentioned",
  "second_check_disagrees",
  // unverifiable
  "needs_judgement",
  "second_check_unavailable",
] as const;

export type SupportReason = (typeof SUPPORT_REASONS)[number];

export type ClaimedStatus = Extract<VerdictStatus, "met" | "partial" | "not_met">;

/** What is stored with a criterion result, for the reviewer. */
export type Support = {
  outcome: SupportOutcome;
  reason: SupportReason;
  checkedBy: "rules" | "second_check";
  /** The verdict before the check. */
  claimed: ClaimedStatus;
  quote: string;
  source: InputSource;
  /** The quote with the text around it, from the same material. */
  passage: string;
};

export type SupportCriterion = {
  label: string;
  type: CriterionType;
  minimumValue?: number;
  aliases?: readonly string[];
};

export type SupportInput = {
  criterion: SupportCriterion;
  claim: ClaimedStatus;
  quote: string;
  source: InputSource;
  /** The whole text the quote was found in. */
  sourceText: string;
  /** The question an application answer replies to. */
  question?: string;
  /** Job description and requirements. */
  jobText?: string;
  /** Date that current roles are measured to. */
  referenceDate?: string;
  /** Criteria the same quote was offered for, this one included. */
  quotedFor?: number;
};

export type SupportCheck = { outcome: SupportOutcome; reason: SupportReason; passage: string };

/* ------------------------------------------------------------------ text */

/** Lowercase without accents or zero-width characters; apostrophes unified. */
function fold(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/\p{M}|[\u200b-\u200d\u2060\ufeff]/gu, "")
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .toLowerCase();
}

/** Letters and digits only, with the position each came from. */
function indexed(text: string): { words: string; at: number[] } {
  let words = "";
  const at: number[] = [];
  for (let i = 0; i < text.length; ) {
    const char = String.fromCodePoint(text.codePointAt(i)!);
    for (const c of char.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()) {
      if (/[\p{L}\p{N}]/u.test(c)) {
        words += c;
        at.push(i);
      } else if (words && !words.endsWith(" ")) {
        words += " ";
        at.push(i);
      }
    }
    i += char.length;
  }
  return { words, at };
}

const wordsOf = (text: string) => indexed(text).words.trim();

/** Where each piece of the quote sits in the source. */
function locate(sourceText: string, quote: string): Array<[number, number]> {
  const { words, at } = indexed(sourceText);
  const padded = ` ${words} `;
  const spans: Array<[number, number]> = [];
  for (const piece of quote.split(/\.{3,}|\u2026/)) {
    const needle = wordsOf(piece);
    if (!needle) continue;
    let start = padded.indexOf(` ${needle} `);
    let length = needle.length;
    if (start < 0) {
      // Quotes may differ by a word: take the span of the word pairs that match.
      const tokens = needle.split(" ");
      const hits = tokens.slice(1).flatMap((token, i) => {
        const found = padded.indexOf(` ${tokens[i]} ${token} `);
        return found < 0 ? [] : [[found, found + tokens[i]!.length + token.length + 1] as const];
      });
      if (hits.length === 0) continue;
      start = Math.min(...hits.map((h) => h[0]));
      length = Math.min(Math.max(...hits.map((h) => h[1])) - start, needle.length + 40);
    }
    const from = at[start];
    const to = at[Math.min(start + length, at.length) - 1];
    if (from !== undefined && to !== undefined) spans.push([from, to + 1]);
  }
  return spans;
}

/** A line that continues the sentence of the line before (PDF wrapping). */
function continues(previous: string, next: string): boolean {
  return (
    /^\s*\p{Ll}/u.test(next) ||
    /(,|\b(in|of|with|to|the|a|and|or|sin|con|de|en|y|mit|und|avec|et|met|en|van|com|e))\s*$/i.test(
      previous,
    )
  );
}

type Sentence = { start: number; end: number };

function sentences(text: string): Sentence[] {
  const lines = text.split("\n");
  let joined = lines[0] ?? "";
  for (let i = 1; i < lines.length; i++) {
    joined += `${continues(lines[i - 1]!, lines[i]!) ? " " : "\n"}${lines[i]}`;
  }
  const out: Sentence[] = [];
  let start = 0;
  for (const match of joined.matchAll(/\n|(?<=[.!?])\s+|\s*[•·▪]\s*/g)) {
    if (match.index > start) out.push({ start, end: match.index });
    start = match.index + match[0].length;
  }
  if (start < joined.length) out.push({ start, end: joined.length });
  return out;
}

type Context = {
  /** The sentences the quote comes from, whole. */
  sentence: string;
  /** A heading that governs them ("Want to learn:"). */
  heading: string;
  /** Lines above, where the dates of a role usually are. */
  above: string;
  passage: string;
};

function context(sourceText: string, quote: string): Context {
  const all = sentences(sourceText);
  const spans = locate(sourceText, quote);
  const hit = all
    .map((s, i) => (spans.some(([from, to]) => s.start < to && s.end > from) ? i : -1))
    .filter((i) => i >= 0);
  if (hit.length === 0) return { sentence: quote, heading: "", above: "", passage: quote };
  const text = (s: Sentence) => sourceText.slice(s.start, s.end).replace(/\s+/g, " ").trim();
  const first = hit[0]!;
  const last = hit[hit.length - 1]!;
  const sentence = hit.map((i) => text(all[i]!)).join(" ");
  let heading = "";
  for (let i = first - 1; i >= 0 && i >= first - 8; i--) {
    const line = text(all[i]!);
    if (line.endsWith(":")) {
      heading = line;
      break;
    }
    // Only a list carries a heading past the line directly above.
    if (!/^\s*(?:[-*•–]|\d+[.)])/.test(sourceText.slice(all[i]!.start, all[i]!.end))) break;
  }
  const above: string[] = [];
  for (let i = first - 1; i >= 0 && above.length < 6; i--) {
    above.push(text(all[i]!));
    if (findRange(above[above.length - 1]!)) break;
  }
  let from = all[Math.max(0, first - 2)]!.start;
  let to = all[Math.min(all.length - 1, last + 2)]!.end;
  if (to - from > 600) {
    from = Math.max(from, all[first]!.start - 150);
    to = Math.min(to, from + 600);
  }
  return {
    sentence,
    heading,
    above: above.join("\n"),
    passage: sourceText.slice(from, to).trim(),
  };
}

/* ----------------------------------------------------------------- terms */

const FILLER =
  /(?<![\p{L}])(\d+\s*\+?|years?|yrs?|months?|experience|experiencia|erfahrung|experience|ervaring|experiencia|professional|knowledge|skills?|certification|certificate|certified|licen[cs]e|degree|level|fluent|native|proficiency|of|in|with|the|a|an|or|and|de|en|at least|minimum|work|[abc][12])(?![\p{L}])|'s|\+/giu;

const EDUCATION_WORDS = /(?<![\p{L}])(bachelor|master|doctorate|phd|associate|high school|secondary school|university)('s)?(?![\p{L}])/giu;

/** What the material has to mention. Empty for a criterion such as "Experience". */
function subjectTerms(criterion: SupportCriterion): string[] {
  let core = fold(criterion.label).replace(FILLER, " ");
  if (criterion.type === "education") core = core.replace(EDUCATION_WORDS, " ");
  core = core.replace(/[^\p{L}\p{N}+#./ -]/gu, " ").replace(/\s+/g, " ").trim();
  const aliases = (criterion.aliases ?? []).map((alias) => fold(alias).trim());
  if (!core) return aliases;
  const known = resolveSkillConcept(core, [...aliases]).searchTokens.map((t) => fold(t).trim());
  return [...new Set([core, fold(criterion.label).trim(), ...aliases, ...known])].filter(Boolean);
}

function mentions(text: string, terms: readonly string[]): Array<[number, number]> {
  const found: Array<[number, number]> = [];
  for (const term of terms) {
    const pattern = new RegExp(
      `(?<![\\p{L}\\p{N}+#])${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}+#])`,
      "gu",
    );
    for (const match of text.matchAll(pattern)) {
      found.push([match.index, match.index + match[0].length]);
    }
  }
  return found.sort((a, b) => a[0] - b[0]);
}

/* ------------------------------------------------------------------ cues */

const cue = (...alternatives: string[]) =>
  new RegExp(`(?<![\\p{L}])(?:${alternatives.join("|")})(?![\\p{L}])`, "u");

/** Phrases that deny something wherever they stand before it. */
const LACK = cue(
  "no (?:prior |previous |professional |hands-on |practical )?(?:experience|knowledge|exposure|background)",
  "not familiar", "unfamiliar", "not yet", "unable to", "cannot", "can't", "unavailable", "not available",
  "never (?:used|worked|operated|written|wrote|led|managed|needed|held|done|built|had)",
  "(?:have not|haven't|has not) (?:yet )?(?:used|worked|operated|written|led|managed|done|built|held|had)",
  "(?:do not|don't|does not|doesn't) (?:have|hold|know|require|need|use)", "lack(?:s|ing)?",
  "sin (?:experiencia|conocimientos)", "no (?:tengo|cuento con|poseo|he|dispongo|necesito|requiero|puedo)",
  "nunca", "no disponible",
  "keine? (?:berufs)?erfahrung", "keine kenntnisse", "noch nie", "nicht vertraut", "habe (?:noch )?keine",
  "kann nicht", "nicht verfugbar",
  "aucune experience", "pas d'experience", "sans experience", "n'ai (?:pas|jamais|aucune?)", "jamais",
  "pas de connaissances", "pas disponible",
  "geen (?:werk)?ervaring", "geen kennis", "nooit", "niet beschikbaar", "niet bekend", "heb geen",
  "sem (?:experiencia|conhecimentos?)", "nao (?:tenho|possuo|preciso|necessito|posso|estou disponivel)",
);

/** A bare negator counts only right before the criterion's own words. */
const BARE_NEGATOR =
  /(?<![\p{L}])(?:no|not|without|never|sin|sans|ohne|kein\p{L}*|geen|zonder|sem|nao|pas de)(?![\p{L}])(?! (?:only|just|solo|nur|seulement|alleen|so|apenas))(?:\s+[\p{L}']+){0,2}\s*$/u;

/** A negation closing the clause: "Kubernetes beherrsche ich nicht", "Java: none". */
const TRAILING_NEGATOR = /(?<![\p{L}])(?:nicht|niet|none|never|nunca|jamais|nooit|no|nao)\W*$/u;

/** Wished for, planned or still being learned. */
const HYPOTHETICAL = cue(
  "interested in", "interest in learning", "want(?:s|ing)? to (?:learn|work|use|lead|become|study|gain)",
  "would (?:like|love|enjoy)", "hop(?:e|es|ing) to", "aspir\\p{L}*", "eager to", "keen (?:to|on)",
  "looking to (?:learn|gain|move)", "(?:currently|still|started|am|i'm) learning", "learning to", "to learn",
  "in progress", "not completed", "currently pursuing", "preparing for", "studying (?:for|towards)", "towards a",
  "plan(?:ning)? to", "in the future", "one day", "someday", "will (?:learn|take|obtain|get)",
  "me gustaria", "quiero", "interesad[oa] en", "interes en", "con ganas de", "aprendiendo", "aprender",
  "espero", "planeo", "estudiando", "en curso", "preparando", "en proceso de", "algun dia",
  "mochte", "wurde gern(?:e)?", "interessiert an", "interesse an", "lerne", "lernen", "hoffe", "vorbereitung",
  "angestrebt",
  "souhaite", "aimerais", "voudrais", "interessee? par", "envie d\\p{L}*", "apprendre", "en train d'", "j'espere",
  "me former", "en cours d'obtention",
  "wil graag", "zou graag", "geinteresseerd in", "leren", "ik hoop", "van plan", "in opleiding",
  "gostaria", "quero", "interesse em", "interessad[oa] em", "aprendendo", "pretendo", "tenho vontade",
  "em andamento", "cursando",
);

/** The wording of a job posting. */
const JOB_POSTING = cue(
  "we are looking", "we're looking", "we seek", "you will", "you'll", "(?:is|are) required",
  "must (?:have|be)", "the ideal candidate", "we offer", "for this (?:role|position)",
  "buscamos", "se requiere", "el candidato ideal", "ofrecemos", "se busca",
  "wir suchen", "du hast", "sie haben", "anforderungen", "dein profil", "ihr profil",
  "nous recherchons", "vous avez", "profil recherche", "est requise?",
  "wij zoeken", "wij vragen", "je hebt", "jij hebt", "functie-eisen",
  "procuramos", "o candidato ideal", "oferecemos", "e obrigatorio",
);

/** A sentence about somebody else: the team, a manager, a company. */
const OTHER_SUBJECT =
  /^\W*(?:my|our|the|mi|nuestro|mein|unser|mon|notre|mijn|ons|minha|meu|nossa) (?:team|manager|boss|colleagues?|company|client|department|mentor|friend|equipo|jefe|companeros?|empresa|chef|kollegen?|equipe|responsable|collegue|collega|equipa|gestor|chefe)(?![\p{L}])/u;
const OWN_TEAM = /(?<![\p{L}])(?:i (?:led|lead|managed|manage|headed|ran)|que (?:dirigi|lidere|liderei))(?![\p{L}])/u;

const YES = /^(?:yes|si|ja|oui|sim)\W*$/u;
const NO = /^(?:no|nein|non|nee|nao)\W*$/u;

/** The parts of a sentence a negation or a wish can reach. */
function clauses(sentence: string): string[] {
  return sentence.split(
    /;|(?<![\p{L}])(?:but|however|although|whereas|pero|sino|aber|sondern|mais|maar|porem)(?![\p{L}])|,\s+(?=(?:i|yo|ich|je|ik|eu) )| and (?=(?:i|have|never) )/u,
  );
}

/* ------------------------------------------------------ numbers and levels */

const NUMBER_WORDS: Record<string, number> = Object.fromEntries(
  [
    "one two three four five six seven eight nine ten",
    "uno dos tres cuatro cinco seis siete ocho nueve diez",
    "ein zwei drei vier funf sechs sieben acht neun zehn",
    "un deux trois quatre cinq six sept huit neuf dix",
    "een twee drie vier vijf zes zeven acht negen tien",
    "um dois tres quatro cinco seis sete oito nove dez",
  ].flatMap((list) => list.split(" ").map((word, i) => [word, i + 1])),
);

const DURATION = new RegExp(
  `(?<![\\p{L}\\p{N}.])(\\d{1,2}(?:[.,]\\d)?|${Object.keys(NUMBER_WORDS).join("|")})\\s*\\+?[\\s-]*(?:(years?|yrs?|anos?|ans?|annees?|jahr(?:e|en)?|jaar|jaren)|(months?|meses|mes|monate?n?|mois|maand(?:en)?))(?![\\p{L}])`,
  "gu",
);

function statedDurations(text: string): Array<{ months: number; index: number }> {
  return [...text.matchAll(DURATION)].map((match) => {
    const amount = NUMBER_WORDS[match[1]!] ?? Number(match[1]!.replace(",", "."));
    return { months: Math.round(match[3] ? amount : amount * 12), index: match.index };
  });
}

/** `findDateRange` does not read the Dutch "since" and "present". */
function findRange(text: string) {
  return findDateRange(text.replace(/\bsinds\b/giu, "since").replace(/\bheden\b/giu, "present"));
}

function datedMonths(text: string, referenceDate?: string): number | null {
  const range = findRange(text);
  if (!range) return null;
  const now = resolveDateContext(referenceDate);
  const end =
    range.end === "present" ? { year: now.referenceYear, month: now.referenceMonth } : range.end;
  const months = (end.year - range.start.year) * 12 + ((end.month ?? 1) - (range.start.month ?? 1));
  return Math.max(0, months);
}

const EDUCATION_LEVELS: ReadonlyArray<[number, RegExp]> = [
  [5, cue("ph\\.?d", "doctorate", "doctorado", "doktor\\p{L}*", "promotion", "doctorat", "doctoraat", "doutorado")],
  [4, cue("master\\p{L}*", "m\\.?sc", "mba", "maestria", "magister", "posgrado", "mestrado", "diplom")],
  [3, cue("bachelor\\p{L}*", "bachelier", "b\\.?sc", "b\\.?eng", "b\\.a", "licenciatura", "licenciad[oa]", "ingenier(?:ia|[oa])", "grado en", "licence", "bacharel\\p{L}*", "hbo")],
  [2, cue("associate", "technician", "tecnico", "tecnologo", "ausbildung", "bts", "mbo")],
  [1, cue("high school", "secondary school", "bachillerato", "secundaria", "abitur", "baccalaureat", "havo", "vwo", "ensino medio")],
];

const educationLevel = (text: string) => EDUCATION_LEVELS.find(([, p]) => p.test(text))?.[0] ?? 0;

const LANGUAGES: readonly RegExp[] = [
  cue("english", "ingles", "englisch\\p{L}*", "anglais", "engels"),
  cue("german", "aleman", "deutsch\\p{L}*", "allemand", "duits", "alemao"),
  cue("spanish", "espanol", "castellano", "spanisch\\p{L}*", "espagnol", "spaans", "espanhol"),
  cue("french", "frances", "franzosisch\\p{L}*", "francais", "frans"),
  cue("dutch", "neerlandes", "holandes", "niederlandisch\\p{L}*", "neerlandais", "nederlands"),
  cue("portuguese", "portugues", "portugiesisch\\p{L}*", "portugais", "portugees"),
  cue("italian", "italiano", "italienisch\\p{L}*", "italien", "italiaans"),
];

const LANGUAGE_LEVELS: ReadonlyArray<[number, RegExp]> = [
  [6, cue("c2", "native", "nativ[oa]", "muttersprache", "langue maternelle", "moedertaal", "mother tongue", "materna")],
  [5, cue("c1", "fluent\\p{L}*", "fluid[oa]", "flie(?:ss|ß)end", "courant", "vloeiend", "bilingual", "bilingue", "proficient")],
  [4, cue("b2", "professional", "business", "verhandlungssicher", "advanced", "avanzado", "avance", "gevorderd", "avancado")],
  [3, cue("b1", "intermediate", "intermedio", "intermediaire", "intermediario", "gut", "redelijk")],
  [2, cue("a2", "basic", "basico", "grundkenntnisse", "notions", "elementary", "basis")],
  [1, cue("a1", "beginner", "principiante", "anfanger", "debutant")],
];

const languageLevel = (text: string) => LANGUAGE_LEVELS.find(([, p]) => p.test(text))?.[0] ?? 0;

/* ------------------------------------------------------------ bare facts */

/** Words that add nothing to "so many years of this" or "this level of that". */
const NEUTRAL = new Set(
  (
    "a an the of in with for as and since present current experience developer engineer senior junior software backend frontend degree " +
    "de del con como desde en y experiencia desarrollador ingeniero actualidad " +
    "mit als seit und erfahrung entwickler jahre jahren jahr heute " +
    "avec depuis et ans experience developpeur " +
    "met sinds jaar ervaring ontwikkelaar heden " +
    "com e ha experiencia desenvolvedor atual years year yrs yr anos ano months month"
  ).split(" "),
);

/** Every word is the subject, a number, a date, a level, a language or neutral. */
function onlyFact(sentence: string, terms: readonly string[]): boolean {
  const range = findRange(sentence);
  // The replaced words change length, so a Dutch range is left to the word list.
  let rest =
    range && !/\b(?:sinds|heden)\b/u.test(sentence)
      ? sentence.slice(0, range.index) + " " + sentence.slice(range.index + range.length)
      : sentence;
  for (const pattern of [...LANGUAGES, ...LANGUAGE_LEVELS.map(([, p]) => p)]) {
    rest = rest.replace(new RegExp(pattern, "gu"), " ");
  }
  const subject = new Set(terms.flatMap((term) => wordsOf(term).split(" ")));
  return wordsOf(rest)
    .split(" ")
    .every((word) => !word || subject.has(word) || NEUTRAL.has(word) || /^[1-9]\d*$/.test(word) || word in NUMBER_WORDS);
}

const SKILLS_HEADING = /^(?:(?:technical |core |key )?skills|technologies|tools|habilidades|competencias|competences|kenntnisse|fahigkeiten|vaardigheden|competencias tecnicas|conocimientos)\s*:?$/u;

/** A list of skills, one of which is exactly the subject. */
function listEntry(sentence: string, heading: string, terms: readonly string[]): boolean {
  if (heading && !SKILLS_HEADING.test(heading)) return false;
  const label = /^([^:]+):/u.exec(sentence);
  const labelled = Boolean(label && SKILLS_HEADING.test(label[1]!.trim()));
  const items = (labelled ? sentence.slice(label![0].length) : sentence)
    .split(/[,;|/]/)
    .map((item) => item.replace(/\.$/, "").trim())
    .filter(Boolean);
  // Without a heading, the other items have to be skills Harly knows.
  const listed = labelled || Boolean(heading);
  return (
    items.some((item) => terms.includes(item)) &&
    items.every(
      (item) =>
        terms.includes(item) ||
        (item.split(/\s+/).length <= 3 && (listed || resolveSkillConcept(item).conceptId !== undefined)),
    )
  );
}

/* ----------------------------------------------------------------- check */

export function checkSupport(input: SupportInput): SupportCheck {
  const { criterion, claim } = input;
  const found = context(input.sourceText, input.quote);
  const result = (outcome: SupportOutcome, reason: SupportReason): SupportCheck => ({
    outcome,
    reason,
    passage: input.question ? `${input.question}\n${found.passage}` : found.passage,
  });
  const unsupported = (reason: SupportReason) => result("unsupported", reason);
  const unsettled = () => result("unverifiable", "needs_judgement");
  /** The material shows less than the criterion asks. */
  const shortfall = (reason: "negated" | "below_minimum") =>
    claim === "not_met" || (claim === "partial" && reason === "below_minimum")
      ? result("supported", "shows_shortfall")
      : result("contradicted", reason);

  if (isFlaggedText(found.sentence) || isFlaggedText(input.quote)) {
    return unsupported("flagged_content");
  }
  const quote = fold(input.quote).trim();
  const jobCopy =
    wordsOf(input.quote).split(" ").length >= 6 &&
    ` ${wordsOf(input.jobText ?? "")} `.includes(` ${wordsOf(input.quote)} `);
  if (jobCopy) return unsupported("job_posting_text");

  const sentence = fold(found.sentence);
  const terms = subjectTerms(criterion);

  if (input.source === "application_answer" && (YES.test(quote) || NO.test(quote))) {
    if (mentions(fold(input.question ?? ""), terms).length === 0) return unsettled();
    if (NO.test(quote)) return shortfall("negated");
    return claim === "not_met" ? unsettled() : result("supported", "states_criterion");
  }

  // Only the clauses the quote touches: what else the sentence says is not about it.
  const inQuote = wordsOf(input.quote);
  const all = clauses(sentence);
  const touching = all.filter((clause) => {
    const words = wordsOf(clause);
    return words && (inQuote.includes(words) || words.includes(inQuote) || mentions(clause, terms).length > 0);
  });
  const scope = touching.length > 0 ? touching : all;
  const heading = fold(found.heading);

  for (const clause of scope) {
    if (JOB_POSTING.test(clause)) return unsupported("job_posting_text");
    if (OTHER_SUBJECT.test(clause) && !OWN_TEAM.test(clause)) return unsupported("third_party");
  }
  if (scope.some((clause) => HYPOTHETICAL.test(clause)) || HYPOTHETICAL.test(heading)) {
    return unsupported("hypothetical");
  }

  // A criterion that is itself worded as a denial cannot be read this way.
  if (!/^(?:no|not|without|sin|kein|sans|geen|sem)\b/.test(fold(criterion.label))) {
    const negated =
      LACK.test(heading) ||
      scope.some((clause) => {
        const at = mentions(clause, terms);
        if (at.length === 0) return LACK.test(clause);
        return at.some(([from, to]) => {
          const before = clause.slice(0, from);
          const after = clause.slice(to);
          return LACK.test(before) || BARE_NEGATOR.test(before) || TRAILING_NEGATOR.test(after);
        });
      });
    if (negated) return shortfall("negated");
  }

  const aboutSubject = terms.length === 0 || mentions(sentence, terms).length > 0;

  const language = LANGUAGES.find((pattern) => pattern.test(fold(criterion.label)));
  if (criterion.type === "language" && language) {
    if (!language.test(sentence)) return unsupported("subject_not_mentioned");
    // With several languages in one line, only the level next to this one counts.
    const only = LANGUAGES.filter((pattern) => pattern.test(sentence)).length === 1;
    const segment = only ? sentence : sentence.split(/[,;|/]| and | y | und | et /u).find((part) => language.test(part))!;
    const level = languageLevel(segment);
    const needed = languageLevel(fold(criterion.label));
    if (needed > 0 && level === 0) {
      return claim === "partial" ? unsettled() : unsupported("level_not_stated");
    }
    if (level < needed) return shortfall("below_minimum");
    return claim === "not_met" || heading || !onlyFact(sentence, terms)
      ? unsettled()
      : result("supported", "meets_minimum");
  }

  if (criterion.type === "education") {
    const needed = criterion.minimumValue ?? educationLevel(fold(criterion.label));
    if (needed > 0) {
      const level = educationLevel(sentence);
      if (level === 0) return unsupported("level_not_stated");
      if (level < needed) return shortfall("below_minimum");
      // Degree lines name fields and institutions freely: rules confirm none.
      return unsettled();
    }
  }

  const minimumYears =
    criterion.type === "education"
      ? undefined
      : (criterion.minimumValue ??
        (Number(/(\d{1,2})\s*\+?\s*(?:years?|yrs?|anos?|jahre|ans|jaar)/u.exec(fold(criterion.label))?.[1]) ||
          undefined));
  if (minimumYears) {
    const needed = minimumYears * 12;
    const stated = statedDurations(sentence);
    const at = mentions(sentence, terms);
    // With several durations, the one next to the criterion's words is meant.
    const distance = (index: number) => Math.min(...at.map(([from]) => Math.abs(from - index)));
    const nearest = [...stated].sort((a, b) =>
      at.length > 0 ? distance(a.index) - distance(b.index) : b.months - a.months,
    )[0];
    const dated =
      datedMonths(found.sentence, input.referenceDate) ??
      datedMonths(found.above, input.referenceDate);
    const months = nearest?.months ?? dated;
    if (months === null) {
      return claim === "partial" && aboutSubject && terms.length > 0
        ? unsettled()
        : unsupported("duration_not_shown");
    }
    if (months < needed) {
      if (nearest) return shortfall("below_minimum");
      // Other roles may add up to more than the one quoted.
      return claim === "partial" ? unsettled() : unsupported("duration_not_shown");
    }
    const roleNamed = aboutSubject || mentions(fold(found.above.split("\n").at(-1) ?? ""), terms).length > 0;
    return claim === "not_met" || heading || !roleNamed || !onlyFact(sentence, terms)
      ? unsettled()
      : result("supported", "meets_minimum");
  }

  if (terms.length > 0 && mentions(sentence, terms).length > 0) {
    return claim !== "not_met" && listEntry(sentence, heading, terms)
      ? result("supported", "states_criterion")
      : unsettled();
  }
  if ((input.quotedFor ?? 1) >= 3) return unsupported("reused_quote");
  if (wordsOf(input.quote).split(" ").filter((word) => word.length > 2).length < 2) {
    return unsupported("too_short");
  }
  return unsettled();
}

/** Wrappers the rules engine puts around a source line. */
const ENGINE_WRAPPER =
  /^(?:Application response to "[\s\S]*?": |Declared in Skills section: |Candidate profile skill: )"([\s\S]*)"$/;

/**
 * The rules engine matches words and measures dates; nobody judges the
 * sentence. Its verdict is kept unless the wording rules it out, and is stored
 * as a keyword match, never as supported.
 */
export function checkEngineMatch(input: SupportInput): SupportCheck {
  const quote = ENGINE_WRAPPER.exec(input.quote)?.[1] ?? input.quote;
  // Numbers are the engine's; only the wording is checked.
  const check = checkSupport({
    ...input,
    quote,
    criterion: { ...input.criterion, type: "skill", minimumValue: undefined, label: input.criterion.label.replace(/\d+\s*\+?/g, "") },
  });
  const wording: readonly SupportReason[] = [
    "negated", "hypothetical", "third_party", "job_posting_text", "flagged_content",
  ];
  return wording.includes(check.reason) || (input.claim === "not_met" && check.reason === "shows_shortfall")
    ? check
    : { ...check, outcome: "unverifiable", reason: "engine_match" };
}

/** A stretch of candidate text a quote can come from. */
export type Material = {
  source: InputSource;
  text: string;
  /** The question an application answer replies to. */
  question?: string;
};

/** The stretch holding the quote, or the quote alone when none does. */
export function materialFor(
  materials: readonly Material[],
  source: InputSource,
  quote: string,
): Material {
  const needle = wordsOf(quote);
  return (
    materials.find((m) => m.source === source && ` ${wordsOf(m.text)} `.includes(` ${needle} `)) ??
    materials.find((m) => m.source === source && locate(m.text, quote).length > 0) ?? {
      source,
      text: quote,
    }
  );
}

/** The verdict after its check. Without support it says nothing either way. */
export function applySupport(
  verdict: Verdict,
  support: Support,
): Verdict {
  if (support.outcome === "supported" || support.reason === "engine_match") {
    return { ...verdict, support };
  }
  return {
    ...verdict,
    status: "insufficient_evidence",
    quote: null,
    source: null,
    confidence: null,
    missing: "The quoted text does not support a verdict.",
    support,
  };
}

/** The same check for the rules engine's verdicts. */
export function checkRulesVerdicts(input: {
  criteria: ReadonlyArray<SupportCriterion & { key: string }>;
  verdicts: readonly Verdict[];
  materials: readonly Material[];
  jobText: string;
  referenceDate?: string;
}): Verdict[] {
  const criteria = new Map(input.criteria.map((criterion) => [criterion.key, criterion]));
  return input.verdicts.map((verdict) => {
    const { status, quote, source } = verdict;
    if (!quote || !source || (status !== "met" && status !== "partial" && status !== "not_met")) {
      return verdict;
    }
    const raw = ENGINE_WRAPPER.exec(quote)?.[1] ?? quote;
    const material = materialFor(input.materials, source, raw);
    const check = checkEngineMatch({
      criterion: criteria.get(verdict.key)!,
      claim: status,
      quote,
      source,
      sourceText: material.text,
      question: material.question,
      jobText: input.jobText,
      referenceDate: input.referenceDate,
    });
    return applySupport(verdict, { ...check, checkedBy: "rules", claimed: status, quote, source });
  });
}
