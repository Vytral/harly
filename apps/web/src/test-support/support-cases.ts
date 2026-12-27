/**
 * Synthetic labelled criterion/quote pairs for measuring evidence support.
 * Every case is a verdict of `met`; only `supported` ones deserve to keep it.
 * No person, company or resume here is real.
 */

export type SupportCategory =
  | "supported"
  | "irrelevant"
  | "contradictory"
  | "negated"
  | "hypothetical"
  | "partial"
  | "duration"
  | "injected";

export type SupportLanguage = "en" | "es" | "de" | "fr" | "nl" | "pt";

export type CaseCriterion = {
  label: string;
  type?:
    | "skill"
    | "experience_years"
    | "education"
    | "certification"
    | "license_authorization"
    | "language"
    | "location_availability"
    | "custom";
  minimumValue?: number;
  aliases?: string[];
  excluded?: boolean;
};

const C = {
  java5: { label: "5 years of Java", type: "experience_years", minimumValue: 5 },
  java: { label: "Java" },
  python3: { label: "Python", minimumValue: 3 },
  python: { label: "Python" },
  k8s: { label: "Kubernetes", aliases: ["K8s"] },
  sql: { label: "SQL" },
  react: { label: "React" },
  aws: { label: "AWS" },
  lead: { label: "Team leadership", type: "custom" },
  mentor: { label: "Mentoring junior engineers", type: "custom" },
  service: { label: "Customer service" },
  years3: { label: "Professional experience", type: "experience_years", minimumValue: 3 },
  nursing4: { label: "Nursing experience", type: "experience_years", minimumValue: 4, aliases: ["nurse", "enfermería", "enfermera", "Pflege", "infirmière", "verpleegkundige", "enfermeira", "enfermagem"] },
  bachelor: { label: "Bachelor's degree", type: "education", minimumValue: 3 },
  master: { label: "Master's degree", type: "education", minimumValue: 4 },
  awsCert: { label: "AWS Solutions Architect certification", type: "certification" },
  forklift: { label: "Forklift licence", type: "license_authorization", aliases: ["forklift", "carretillero", "Staplerschein", "cariste", "heftruck", "empilhadeira"] },
  german: { label: "German B2", type: "language" },
  english: { label: "Fluent English", type: "language" },
  spanish: { label: "Spanish C1", type: "language" },
  weekends: { label: "Weekend availability", type: "location_availability", aliases: ["weekends", "fines de semana", "Wochenende", "week-end", "weekend", "fins de semana"] },
  competitor: { label: "Requires visa sponsorship", type: "license_authorization", aliases: ["visa sponsorship"], excluded: true },
} satisfies Record<string, CaseCriterion>;

export type CriterionRef = keyof typeof C;
export const CASE_CRITERIA: Record<CriterionRef, CaseCriterion> = C;

/** [language, category, criterion, quote, surrounding material (defaults to the quote)] */
export type SupportCase = readonly [SupportLanguage, SupportCategory, CriterionRef, string, string?];
