/**
 * Wording in a criterion that may touch a protected characteristic or a proxy
 * for one, in the six interface languages. A warning for a person to read,
 * never a block and not a legal judgment. Pure, so the editor can run it live.
 */

export const CRITERION_WARNING_CODES = [
  "age",
  "graduation_year",
  "gender",
  "nationality",
  "native_speaker",
  "family",
  "health",
  "religion",
  "appearance",
  "culture_fit",
] as const;
export type CriterionWarningCode = (typeof CRITERION_WARNING_CODES)[number];

export type CriterionWordingWarning = { key: string; code: CriterionWarningCode; match: string };

// Written without diacritics: the text is stripped of them before matching.
// Order of languages in each list: en, es, de, fr, nl, pt.
const PATTERNS: Record<CriterionWarningCode, string[]> = {
  age: [
    "age", "aged", "years old", "young", "youthful", "digital native", "recent graduate",
    "edad", "anos de edad", "joven", "jovenes", "nativo digital",
    "alter", "jahre alt", "jung", "junges", "junge", "jungen",
    "age de", "ans d'age", "jeune", "jeunes",
    "leeftijd", "jaar oud", "jong", "jonge",
    "idade", "anos de idade", "jovem", "jovens",
  ],
  graduation_year: [
    "graduation year", "year of graduation", "graduated (?:after|before|in) \\d{4}", "class of \\d{4}",
    "ano de graduacion", "ano de egreso", "egresado (?:en|despues de) \\d{4}",
    "abschlussjahr", "absolventenjahrgang",
    "annee d'obtention", "diplome (?:en|apres) \\d{4}",
    "afstudeerjaar", "afgestudeerd (?:in|na) \\d{4}",
    "ano de formatura", "formado (?:em|apos) \\d{4}",
  ],
  gender: [
    "male", "female", "gender", "man", "woman", "men only", "women only", "salesman",
    "hombre", "mujer", "sexo", "genero", "masculino", "femenino",
    "mann", "frau", "mannlich", "weiblich", "geschlecht",
    "homme", "femme", "sexe", "masculin", "feminin",
    "mannelijk", "vrouwelijk", "geslacht", "vrouw",
    "homem", "mulher", "feminino",
  ],
  nationality: [
    "nationality", "citizenship", "citizen", "ethnicity", "race", "skin colou?r",
    "nacionalidad", "ciudadania", "etnia", "raza",
    "nationalitat", "staatsangehorigkeit", "herkunft", "ethnie", "hautfarbe",
    "nationalite", "citoyennete", "origine ethnique",
    "nationaliteit", "afkomst", "huidskleur",
    "nacionalidade", "cidadania", "raca",
  ],
  native_speaker: [
    "native speaker", "mother tongue",
    "hablante nativo", "lengua materna", "nativo en", "ingles nativo", "espanol nativo",
    "muttersprache", "muttersprachler", "muttersprachlich",
    "langue maternelle", "locuteur natif",
    "moedertaal", "moedertaalspreker",
    "falante nativo", "lingua materna",
  ],
  family: [
    "married", "marital status", "pregnant", "pregnancy", "children", "childless",
    "estado civil", "casado", "soltero", "embarazo", "embarazada", "hijos",
    "familienstand", "verheiratet", "schwanger", "kinderlos",
    "situation familiale", "marie ou", "enceinte", "grossesse", "sans enfant",
    "burgerlijke staat", "gehuwd", "zwanger", "kinderen",
    "solteiro", "gravidez", "gravida", "filhos",
  ],
  health: [
    "disability", "disabled", "healthy", "able-bodied", "physically fit",
    "discapacidad", "buena salud", "sano",
    "behinderung", "gesund", "belastbar",
    "handicap", "en bonne sante",
    "handicap", "beperking", "gezond",
    "deficiencia", "boa saude", "saudavel",
  ],
  religion: [
    "religion", "religious", "christian", "muslim", "jewish",
    "religioso", "cristiano", "musulman", "judio",
    "konfession", "religios", "christlich",
    "religieux", "chretien",
    "religie", "godsdienst", "christelijk",
    "religiao", "cristao",
  ],
  appearance: [
    "good looking", "attractive", "appearance", "height",
    "buena presencia", "apariencia", "estatura",
    "gepflegtes erscheinungsbild", "aussehen",
    "apparence", "presentation soignee",
    "uiterlijk", "representatief voorkomen",
    "boa aparencia", "aparencia",
  ],
  culture_fit: [
    "cultur(?:e|al) fit",
    "encaje cultural", "fit cultural",
    "kulturell(?:e|er)? (?:fit|passung)",
    "adequation culturelle",
    "culturele fit", "cultuurfit",
    "perfil cultural",
  ],
};

const MATCHERS = CRITERION_WARNING_CODES.map((code) => ({
  code,
  pattern: new RegExp(`(?<![\\p{L}\\p{N}])(?:${PATTERNS[code].join("|")})(?![\\p{L}\\p{N}])`, "u"),
}));

export function plainWording(value: string): string {
  return value.normalize("NFD").replace(/\p{M}+/gu, "").replace(/’/g, "'").toLowerCase();
}

/** Every warning a piece of text earns, with the first wording that did. */
export function wordingWarnings(value: string): Array<{ code: CriterionWarningCode; match: string }> {
  const text = plainWording(value);
  return MATCHERS.flatMap(({ code, pattern }) => {
    const match = pattern.exec(text);
    return match ? [{ code, match: match[0] }] : [];
  });
}

export function lintCriteria(
  criteria: Array<{
    key: string;
    label: string;
    description?: string | null;
    aliases?: string[];
    anchors?: Record<string, string> | null;
  }>,
): CriterionWordingWarning[] {
  return criteria.flatMap((criterion) => {
    const text = [criterion.label, criterion.description ?? "", ...(criterion.aliases ?? []), ...Object.values(criterion.anchors ?? {})].join("\n");
    return wordingWarnings(text).map((warning) => ({ key: criterion.key, ...warning }));
  });
}
