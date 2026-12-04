import {
  type SelfIdDimension,
  type SelfIdRegion,
  type SelfIdentificationSettings,
  SELF_ID_DIMENSIONS,
} from "./config";

/**
 * The voluntary self-identification questions per region, and how an answer
 * set becomes one `candidate_demographics` row.
 *
 * Preset wording is the official English text of the source it cites (see
 * SELF_ID_SOURCES); it is shown in English whatever the career site language,
 * because no official translation exists for most of it. The exception is the
 * Canada preset, whose definitions are official in both languages (the
 * Employment Equity Act is enacted in English and French): it is shown in
 * French when the career site language is French. Only the interface around
 * it (intro, "I don't wish to answer", consent) is translated.
 *
 * Verified 2026-12-01:
 * - US race/ethnicity: EEOC EEO-1 Component 1 Instruction Booklet, Appendix B
 *   (OMB 3046-0049, expires 11/30/2026). Sex: EEO-1 reports binary sex.
 * - US protected veterans: 41 CFR 60-300.2 definitions and the pre-offer
 *   invitation in Appendix B to part 60-300 (eCFR, current 2026-11-27).
 * - US disability: OFCCP discontinued Form CC-305 effective 2026-09-21 (Section
 *   503 final rule, 91 FR 54482) and now treats pre-offer disability questions
 *   as inconsistent with the ADA, so the US preset does not ask about it.
 * - UK: ONS 2021 Census ethnic groups (GOV.UK "List of ethnic groups");
 *   disability as defined in the Equality Act 2010, s. 6(1).
 * - Canada: Employment Equity Act (S.C. 1995, c. 44), s. 3 definitions, English
 *   and French, consolidation current to 2026-11-26. The modernization
 *   proposals (Black people and 2SLGBTQI+ people as designated groups, "Indigenous"
 *   and "racialized" terminology) are not enacted: the consolidated text still
 *   reads "Aboriginal peoples" and "members of visible minorities", so the
 *   preset keeps the Act's four designated groups. The question labels (as
 *   opposed to the definitions) are Harly's own plain-language wording.
 */

/** Answer value meaning "I don't wish to answer". Never shown as text. */
export const DECLINED = "declined";

export type SelfIdOption = {
  value: string;
  label: string;
  description?: string;
  /** Heading the option is listed under (UK ethnic groups). */
  group?: string;
};

export type SelfIdQuestion = {
  /** Form field suffix; also the key in the answers map. */
  key: string;
  dimension: SelfIdDimension;
  label: string;
  /** Official definitions shown above the options. */
  definitions?: string[];
  options: SelfIdOption[];
};

export type SelfIdSource = { label: string; url: string };

export type SelfIdLanguage = "en" | "fr";

export type SelfIdForm = {
  region: SelfIdRegion;
  /** Language of the preset wording (labels and definitions). */
  language: SelfIdLanguage;
  /** True when labels are official English wording that must not be translated. */
  officialWording: boolean;
  questions: SelfIdQuestion[];
  sources: SelfIdSource[];
};

export const SELF_ID_SOURCES: Record<Exclude<SelfIdRegion, "custom">, SelfIdSource[]> = {
  us: [
    {
      label: "EEOC, EEO-1 Component 1 Instruction Booklet, Appendix B (OMB 3046-0049)",
      url: "https://www.eeoc.gov/data/eeo-data-collections",
    },
    {
      label: "41 CFR 60-300.2 and Appendix B to part 60-300 (VEVRAA)",
      url: "https://www.ecfr.gov/current/title-41/subtitle-B/chapter-60/part-60-300",
    },
    {
      label: "OFCCP: Form CC-305 discontinued effective September 21, 2026",
      url: "https://www.dol.gov/agencies/ofccp/self-id-forms",
    },
  ],
  uk: [
    {
      label: "GOV.UK, List of ethnic groups (2021 Census, England and Wales)",
      url: "https://www.ethnicity-facts-figures.service.gov.uk/style-guide/ethnic-groups/",
    },
    { label: "Equality Act 2010, section 6", url: "https://www.legislation.gov.uk/ukpga/2010/15/section/6" },
  ],
  ca: [
    {
      label: "Employment Equity Act (S.C. 1995, c. 44), section 3",
      url: "https://laws-lois.justice.gc.ca/eng/acts/E-5.401/page-1.html",
    },
  ],
};

/** French when the career site or form locale is French (`fr`, `fr-CA`, ...), English otherwise. */
export function selfIdLanguageFor(locale: string | null | undefined): SelfIdLanguage {
  return locale?.toLowerCase().split(/[-_]/)[0] === "fr" ? "fr" : "en";
}

const YES = "yes";
const NO = "no";

const US_VETERAN_DEFINITIONS = [
  "This employer is a Government contractor subject to the Vietnam Era Veterans' Readjustment Assistance Act of 1974, as amended by the Jobs for Veterans Act of 2002, 38 U.S.C. 4212 (VEVRAA), which requires Government contractors to take affirmative action to employ and advance in employment: (1) disabled veterans; (2) recently separated veterans; (3) active duty wartime or campaign badge veterans; and (4) Armed Forces service medal veterans.",
  "A “disabled veteran” is one of the following: a veteran of the U.S. military, ground, naval or air service who is entitled to compensation (or who but for the receipt of military retired pay would be entitled to compensation) under laws administered by the Secretary of Veterans Affairs; or a person who was discharged or released from active duty because of a service-connected disability.",
  "A “recently separated veteran” means any veteran during the three-year period beginning on the date of such veteran's discharge or release from active duty in the U.S. military, ground, naval, or air service.",
  "An “active duty wartime or campaign badge veteran” means a veteran who served on active duty in the U.S. military, ground, naval or air service during a war, or in a campaign or expedition for which a campaign badge has been authorized under the laws administered by the Department of Defense.",
  "An “Armed forces service medal veteran” means a veteran who, while serving on active duty in the U.S. military, ground, naval or air service, participated in a United States military operation for which an Armed Forces service medal was awarded pursuant to Executive Order 12985.",
  "If you believe you belong to any of the categories of protected veterans listed above, please indicate by checking the appropriate box below. As a Government contractor subject to VEVRAA, we request this information in order to measure the effectiveness of the outreach and positive recruitment efforts we undertake pursuant to VEVRAA.",
];

const US_QUESTIONS: SelfIdQuestion[] = [
  {
    key: "gender",
    dimension: "gender",
    label: "Sex",
    options: [
      { value: "female", label: "Female" },
      { value: "male", label: "Male" },
    ],
  },
  {
    key: "hispanic",
    dimension: "ethnicity",
    label: "Are you Hispanic or Latino?",
    definitions: [
      "Hispanic or Latino: A person of Cuban, Mexican, Puerto Rican, South or Central American, or other Spanish culture or origin regardless of race.",
    ],
    options: [
      { value: YES, label: "Yes" },
      { value: NO, label: "No" },
    ],
  },
  {
    key: "race",
    dimension: "ethnicity",
    label: "Race",
    options: [
      {
        value: "white",
        label: "White",
        description: "A person having origins in any of the original peoples of Europe, the Middle East, or North Africa.",
      },
      {
        value: "black_african_american",
        label: "Black or African American",
        description: "A person having origins in any of the black racial groups of Africa.",
      },
      {
        value: "native_hawaiian_pacific_islander",
        label: "Native Hawaiian or Other Pacific Islander",
        description: "A person having origins in any of the peoples of Hawaii, Guam, Samoa, or other Pacific Islands.",
      },
      {
        value: "asian",
        label: "Asian",
        description:
          "A person having origins in any of the original peoples of the Far East, Southeast Asia, or the Indian Subcontinent, including, for example, Cambodia, China, India, Japan, Korea, Malaysia, Pakistan, the Philippine Islands, Thailand, and Vietnam.",
      },
      {
        value: "american_indian_alaska_native",
        label: "American Indian or Alaska Native",
        description:
          "A person having origins in any of the original peoples of North and South America (including Central America), and who maintain tribal affiliation or community attachment.",
      },
      {
        value: "two_or_more_races",
        label: "Two or More Races",
        description:
          "All persons who identify with more than one of the above five races (White, Black or African American, Native Hawaiian or Other Pacific Islander, Asian, American Indian or Alaska Native).",
      },
    ],
  },
  {
    key: "veteran",
    dimension: "veteranStatus",
    label: "Protected veteran status",
    definitions: US_VETERAN_DEFINITIONS,
    options: [
      { value: "protected_veteran", label: "I identify as one or more of the classifications of protected veteran listed above" },
      { value: "not_protected_veteran", label: "I am not a protected veteran" },
    ],
  },
];

const UK_ETHNIC_GROUPS: Array<{ group: string; options: Array<[string, string]> }> = [
  {
    group: "Asian or Asian British",
    options: [
      ["asian_indian", "Indian"],
      ["asian_pakistani", "Pakistani"],
      ["asian_bangladeshi", "Bangladeshi"],
      ["asian_chinese", "Chinese"],
      ["asian_other", "Any other Asian background"],
    ],
  },
  {
    group: "Black, Black British, Caribbean or African",
    options: [
      ["black_caribbean", "Caribbean"],
      ["black_african", "African"],
      ["black_other", "Any other Black, Black British, or Caribbean background"],
    ],
  },
  {
    group: "Mixed or multiple ethnic groups",
    options: [
      ["mixed_white_black_caribbean", "White and Black Caribbean"],
      ["mixed_white_black_african", "White and Black African"],
      ["mixed_white_asian", "White and Asian"],
      ["mixed_other", "Any other Mixed or multiple ethnic background"],
    ],
  },
  {
    group: "White",
    options: [
      ["white_british", "English, Welsh, Scottish, Northern Irish or British"],
      ["white_irish", "Irish"],
      ["white_gypsy_traveller", "Gypsy or Irish Traveller"],
      ["white_roma", "Roma"],
      ["white_other", "Any other White background"],
    ],
  },
  {
    group: "Other ethnic group",
    options: [
      ["other_arab", "Arab"],
      ["other_any", "Any other ethnic group"],
    ],
  },
];

const UK_QUESTIONS: SelfIdQuestion[] = [
  {
    key: "gender",
    dimension: "gender",
    label: "What is your sex?",
    options: [
      { value: "female", label: "Female" },
      { value: "male", label: "Male" },
    ],
  },
  {
    key: "ethnicity",
    dimension: "ethnicity",
    label: "What is your ethnic group?",
    options: UK_ETHNIC_GROUPS.flatMap(({ group, options }) =>
      options.map(([value, label]) => ({ value, label, group })),
    ),
  },
  {
    key: "disability",
    dimension: "disability",
    label: "Do you consider yourself to have a disability?",
    definitions: [
      "Under the Equality Act 2010, a person has a disability if they have a physical or mental impairment, and the impairment has a substantial and long-term adverse effect on their ability to carry out normal day-to-day activities.",
    ],
    options: [
      { value: "has_disability", label: "Yes" },
      { value: "no_disability", label: "No" },
    ],
  },
];

const CA_QUESTIONS: SelfIdQuestion[] = [
  {
    key: "gender",
    dimension: "gender",
    label: "What is your gender?",
    options: [
      { value: "woman", label: "Woman" },
      { value: "man", label: "Man" },
      { value: "another_gender", label: "Another gender" },
    ],
  },
  {
    key: "indigenous",
    dimension: "ethnicity",
    label: "Are you an Indigenous person (First Nations, Inuit or Métis)?",
    definitions: [
      "Employment Equity Act, s. 3: “Aboriginal peoples means persons who are Indians, Inuit or Métis.”",
    ],
    options: [
      { value: YES, label: "Yes" },
      { value: NO, label: "No" },
    ],
  },
  {
    key: "visibleMinority",
    dimension: "ethnicity",
    label: "Are you a member of a visible minority?",
    definitions: [
      "Employment Equity Act, s. 3: “members of visible minorities means persons, other than Aboriginal peoples, who are non-Caucasian in race or non-white in colour.”",
    ],
    options: [
      { value: YES, label: "Yes" },
      { value: NO, label: "No" },
    ],
  },
  {
    key: "disability",
    dimension: "disability",
    label: "Are you a person with a disability?",
    definitions: [
      "Employment Equity Act, s. 3: “persons with disabilities means persons who have a long-term or recurring physical, mental, sensory, psychiatric or learning impairment and who (a) consider themselves to be disadvantaged in employment by reason of that impairment, or (b) believe that a employer or potential employer is likely to consider them to be disadvantaged in employment by reason of that impairment, and includes persons whose functional limitations owing to their impairment have been accommodated in their current job or workplace.”",
    ],
    options: [
      { value: "has_disability", label: "Yes" },
      { value: "no_disability", label: "No" },
    ],
  },
];

/**
 * Canada preset in French. Definitions are the official French text of the
 * Loi sur l’équité en matière d’emploi (L.C. 1995, ch. 44), art. 3. Option
 * values are the same as in English, so answers are language independent.
 */
const CA_QUESTIONS_FR: SelfIdQuestion[] = [
  {
    key: "gender",
    dimension: "gender",
    label: "Quel est votre genre?",
    options: [
      { value: "woman", label: "Femme" },
      { value: "man", label: "Homme" },
      { value: "another_gender", label: "Autre genre" },
    ],
  },
  {
    key: "indigenous",
    dimension: "ethnicity",
    label: "Êtes-vous une personne autochtone (Premières Nations, Inuit ou Métis)?",
    definitions: [
      "Loi sur l’équité en matière d’emploi, art. 3 : « autochtones Les Indiens, les Inuit et les Métis. »",
    ],
    options: [
      { value: YES, label: "Oui" },
      { value: NO, label: "Non" },
    ],
  },
  {
    key: "visibleMinority",
    dimension: "ethnicity",
    label: "Faites-vous partie d’une minorité visible?",
    definitions: [
      "Loi sur l’équité en matière d’emploi, art. 3 : « minorités visibles Font partie des minorités visibles les personnes, autres que les autochtones, qui ne sont pas de race blanche ou qui n’ont pas la peau blanche. »",
    ],
    options: [
      { value: YES, label: "Oui" },
      { value: NO, label: "Non" },
    ],
  },
  {
    key: "disability",
    dimension: "disability",
    label: "Êtes-vous une personne handicapée?",
    definitions: [
      "Loi sur l’équité en matière d’emploi, art. 3 : « personnes handicapées Les personnes qui ont une déficience durable ou récurrente soit de leurs capacités physiques, mentales ou sensorielles, soit d’ordre psychiatrique ou en matière d’apprentissage et : a) soit considèrent qu’elles ont des aptitudes réduites pour exercer un emploi; b) soit pensent qu’elles risquent d’être classées dans cette catégorie par leur employeur ou par d’éventuels employeurs en raison d’une telle déficience. La présente définition vise également les personnes dont les limitations fonctionnelles liées à leur déficience font l’objet de mesures d’adaptation pour leur emploi ou dans leur lieu de travail. »",
    ],
    options: [
      { value: "has_disability", label: "Oui" },
      { value: "no_disability", label: "Non" },
    ],
  },
];

const CA_SOURCES_FR: SelfIdSource[] = [
  {
    label: "Loi sur l’équité en matière d’emploi (L.C. 1995, ch. 44), article 3",
    url: "https://laws-lois.justice.gc.ca/fra/lois/E-5.401/page-1.html",
  },
];

const PRESET_QUESTIONS: Record<Exclude<SelfIdRegion, "custom">, SelfIdQuestion[]> = {
  us: US_QUESTIONS,
  uk: UK_QUESTIONS,
  ca: CA_QUESTIONS,
};

/** Which dimensions a region asks about (for the settings summary). */
export function selfIdDimensionsFor(settings: SelfIdentificationSettings): SelfIdDimension[] {
  return Array.from(new Set(selfIdQuestionsFor(settings).map((question) => question.dimension)));
}

function selfIdQuestionsFor(settings: SelfIdentificationSettings, language: SelfIdLanguage = "en"): SelfIdQuestion[] {
  if (settings.region === "ca" && language === "fr") return CA_QUESTIONS_FR;
  if (settings.region !== "custom") return PRESET_QUESTIONS[settings.region];
  return SELF_ID_DIMENSIONS.flatMap((dimension) => {
    const custom = settings.custom[dimension];
    if (!custom.enabled || custom.options.length === 0) return [];
    return [
      {
        key: dimension,
        dimension,
        label: custom.question,
        options: custom.options.map((option) => ({ value: option, label: option })),
      },
    ];
  });
}

/**
 * The questions to render, or null when there is nothing to ask. Pass the
 * career site or form locale to get the Canada preset in French; every other
 * preset stays in its official language.
 */
export function resolveSelfIdForm(settings: SelfIdentificationSettings, locale?: string | null): SelfIdForm | null {
  const language = selfIdLanguageFor(locale);
  const questions = selfIdQuestionsFor(settings, language);
  if (questions.length === 0) return null;
  const french = settings.region === "ca" && language === "fr";
  return {
    region: settings.region,
    language: french ? "fr" : "en",
    officialWording: settings.region !== "custom",
    questions,
    sources: settings.region === "custom" ? [] : french ? CA_SOURCES_FR : SELF_ID_SOURCES[settings.region],
  };
}

/** Form field name of one self-identification question. Kept apart from question ids. */
export function selfIdFieldName(key: string) {
  return `selfId__${key}`;
}
export const SELF_ID_CONSENT_FIELD = "selfId__consent";

export type SelfIdDemographics = Record<SelfIdDimension, string | null>;

export type SelfIdParseResult =
  | { ok: true; demographics: SelfIdDemographics | null }
  | { ok: false; error: "invalidAnswer" | "consentRequired"; field?: string };

function answerFor(question: SelfIdQuestion, raw: unknown): string | null | undefined {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value) return null;
  if (value === DECLINED) return DECLINED;
  return question.options.some((option) => option.value === value) ? value : undefined;
}

/**
 * Turn the submitted answers into one demographics row.
 *
 * Blank answers are not recorded. "I don't wish to answer" is recorded as
 * `declined`. Sharing any actual answer requires the consent box, because the
 * data is special-category data in many jurisdictions. Returns
 * `demographics: null` when nothing was answered.
 */
export function parseSelfIdAnswers(
  form: SelfIdForm,
  read: (field: string) => unknown,
): SelfIdParseResult {
  const answers: Record<string, string | null> = {};
  for (const question of form.questions) {
    const field = selfIdFieldName(question.key);
    const answer = answerFor(question, read(field));
    if (answer === undefined) return { ok: false, error: "invalidAnswer", field };
    answers[question.key] = answer;
  }

  const demographics: SelfIdDemographics = { gender: null, ethnicity: null, disability: null, veteranStatus: null };
  if (form.region === "us") {
    demographics.gender = answers.gender ?? null;
    const hispanic = answers.hispanic ?? null;
    const race = answers.race ?? null;
    // EEO-1: Hispanic or Latino is reported regardless of race; otherwise the race.
    demographics.ethnicity =
      hispanic === YES
        ? "hispanic_latino"
        : race && race !== DECLINED
          ? race
          : hispanic === DECLINED || race === DECLINED
            ? DECLINED
            : null;
    demographics.veteranStatus = answers.veteran ?? null;
  } else if (form.region === "ca") {
    demographics.gender = answers.gender ?? null;
    const indigenous = answers.indigenous ?? null;
    const visible = answers.visibleMinority ?? null;
    // The Act defines visible minorities as persons other than Aboriginal peoples.
    demographics.ethnicity =
      indigenous === YES
        ? "indigenous"
        : visible === YES
          ? "visible_minority"
          : indigenous === NO && visible === NO
            ? "not_designated"
            : indigenous === DECLINED || visible === DECLINED
              ? DECLINED
              : null;
    demographics.disability = answers.disability ?? null;
  } else {
    for (const question of form.questions) {
      demographics[question.dimension] = answers[question.key] ?? null;
    }
  }

  const values = Object.values(demographics);
  if (values.every((value) => value === null)) return { ok: true, demographics: null };
  const sharesAnswer = values.some((value) => value !== null && value !== DECLINED);
  if (sharesAnswer && read(SELF_ID_CONSENT_FIELD) !== "true") {
    return { ok: false, error: "consentRequired", field: SELF_ID_CONSENT_FIELD };
  }
  return { ok: true, demographics };
}

/** Official option label for a stored preset code (race, UK ethnic group), or null. */
export function officialSelfIdLabel(code: string): string | null {
  for (const questions of Object.values(PRESET_QUESTIONS)) {
    for (const question of questions) {
      const option = question.options.find((candidate) => candidate.value === code);
      if (option && option.value !== YES && option.value !== NO) return option.label;
    }
  }
  return null;
}
