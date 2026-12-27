import type { ScoreCandidateInput } from "@/lib/ai/surfaces/score-candidate";
import type { EvaluationCriterion } from "@/lib/evaluation/verdicts";

/** Made-up material for testing a model. */
export const SAMPLE_INPUT: ScoreCandidateInput = {
  job: {
    title: "Warehouse Coordinator",
    description: "Plan shifts and keep stock records.",
    requirements: null,
    sector: null,
    experienceLevel: null,
    education: null,
    keywords: [],
    evaluationMode: "balanced",
  },
  candidate: {
    fullName: "Sample Applicant",
    headline: null,
    location: null,
    resumeText: "Warehouse assistant for three years. Kept the stock records and planned the weekly shifts.",
    answers: [],
    skills: ["Inventory"],
  },
};

export const SAMPLE_CRITERIA: EvaluationCriterion[] = [
  { key: "stock", label: "Keeps stock records", type: "skill", importance: "required", weight: 60, aliases: [], description: null, assessedIn: "application" },
  { key: "shifts", label: "Plans shifts", type: "skill", importance: "preferred", weight: 40, aliases: [], description: null, assessedIn: "application" },
];
