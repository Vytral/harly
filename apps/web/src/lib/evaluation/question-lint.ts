import { plainWording, wordingWarnings, type CriterionWarningCode } from "./criteria-lint";

/**
 * Interview questions that may touch age, family, health, origin and the like,
 * in the six interface languages. Advice for the person writing or asking one:
 * never a block, not a legal judgment, and silence proves nothing. Pure.
 */

export const QUESTION_WARNING_CODES = [
  "age",
  "graduation_year",
  "gender",
  "nationality",
  "native_speaker",
  "family",
  "health",
  "religion",
  "appearance",
] as const;
export type QuestionWarningCode = (typeof QUESTION_WARNING_CODES)[number];

// How a question is asked, beyond the words criteria use. Without diacritics;
// order of languages in each list: en, es, de, fr, nl, pt.
const PATTERNS: Partial<Record<QuestionWarningCode, string[]>> = {
  age: [
    "how old", "when were you born", "date of birth", "birth ?year", "retire(?:ment)?",
    "cuantos anos tienes", "fecha de nacimiento", "cuando naciste", "jubil(?:as|arte|acion)",
    "wie alt", "geburtsdatum", "geburtsjahr", "wann (?:bist du|sind sie) geboren", "(?:in )?rente gehen",
    "quel age", "date de naissance", "quand (?:es-tu|etes-vous) nee?", "retraite",
    "hoe oud", "geboortedatum", "wanneer ben je geboren", "pensioen",
    "quantos anos (?:voce )?tem", "data de nascimento", "quando voce nasceu", "aposentar",
  ],
  family: [
    "kids", "child ?care", "maternity", "paternity", "parental leave", "start(?:ing)? a family",
    "plan(?:ning)? (?:on having|to have) (?:a baby|children|kids)", "your (?:husband|wife|boyfriend|girlfriend)",
    "tienes hijos", "quien cuida", "baja (?:maternal|de maternidad|de paternidad)", "tu (?:marido|esposa|mujer)",
    "hast du kinder", "haben sie kinder", "kinderwunsch", "kinderbetreuung", "elternzeit", "familienplanung",
    "des enfants", "conge (?:maternite|parental|paternite)", "garde d'enfants", "votre (?:mari|epouse|conjointe?)",
    "kinderwens", "kinderopvang", "ouderschapsverlof", "zwangerschaps?verlof",
    "tem filhos", "licenca (?:maternidade|paternidade)", "creche", "seu (?:marido|esposa)",
  ],
  health: [
    "your health", "sick (?:days|leave)", "medical (?:condition|history)", "illness", "medication",
    "enfermedad(?:es)?", "baja medica", "medicacion", "tu salud",
    "krank(?:heit|heiten|heitstage)?", "krankgeschrieben", "medikamente", "deine gesundheit",
    "maladie", "arret de travail", "medicaments", "votre sante",
    "ziek(?:te|teverzuim|teverlof)?", "medicijnen", "je gezondheid",
    "doenca", "atestado medico", "medicamento", "sua saude",
  ],
  nationality: [
    "where (?:are|were) you (?:originally )?(?:from|born)", "where (?:are|were) your parents (?:from|born)", "your accent",
    "de donde (?:eres|vienes|son tus padres)", "donde naciste", "tu acento",
    "woher (?:kommst du|kommen sie|stammst du)", "wo (?:bist du|sind sie) geboren", "dein akzent", "migrationshintergrund",
    "d'ou (?:venez|viens)", "ou (?:es-tu|etes-vous) nee?", "votre accent", "ton accent",
    "waar (?:kom je|komt u) (?:oorspronkelijk )?vandaan", "waar ben je geboren", "je accent",
    "de onde voce e", "onde voce nasceu", "seu sotaque",
  ],
};

const MATCHERS = Object.entries(PATTERNS).map(([code, patterns]) => ({
  code: code as QuestionWarningCode,
  pattern: new RegExp(`(?<![\\p{L}\\p{N}])(?:${patterns.join("|")})(?![\\p{L}\\p{N}])`, "u"),
}));

/** "man" is "one does" in German and an ordinary word in Dutch. */
const AMBIGUOUS = new Set(["man"]);

const flagged = (code: CriterionWarningCode): code is QuestionWarningCode =>
  (QUESTION_WARNING_CODES as readonly string[]).includes(code);

export function lintQuestion(text: string): QuestionWarningCode[] {
  const codes = new Set<QuestionWarningCode>();
  for (const { code, match } of wordingWarnings(text)) {
    if (flagged(code) && !AMBIGUOUS.has(match)) codes.add(code);
  }
  const value = plainWording(text);
  for (const { code, pattern } of MATCHERS) if (pattern.test(value)) codes.add(code);
  return QUESTION_WARNING_CODES.filter((code) => codes.has(code));
}
