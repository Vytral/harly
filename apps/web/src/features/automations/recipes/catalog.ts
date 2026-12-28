/**
 * The recipes of the "New automation" dialog. Client-safe.
 *
 * A recipe is one trigger and one step. It asks only what it needs and is turned
 * into an automation file, so it goes through the same matching and checks as an
 * import. `scenarios.ts` needs an entry for every id here.
 */
import type { StageKind } from "@harly/db/stage-kind";

export const RECIPE_IDS = [
  "assignApplications",
  "announceApplications",
  "idleApplications",
  "schedulingLink",
  "panelFeedback",
  "overdueFeedback",
  "noShow",
  "offerExpiring",
  "hireNotice",
  "overdueDocuments",
] as const;
export type RecipeId = (typeof RECIPE_IDS)[number];

export type RecipeCategory = "applications" | "interviews" | "offers";

export type Recipients = "owner" | "job_team" | "members";

export type Answers = {
  /** Empty or absent: every job. */
  jobId?: string;
  /** Empty: any stage. */
  stageKind?: StageKind | "";
  days?: number;
  who?: Recipients;
  members?: string[];
  pool?: "job_team" | "members";
  interviewTypeId?: string;
  /** Empty: the person creating the automation. */
  assigneeId?: string;
};

export type Question = "jobId" | "stageKind" | "days" | "who" | "pool" | "interviewTypeId" | "assigneeId";

export type Recipe = {
  id: RecipeId;
  category: RecipeCategory;
  questions: readonly Question[];
  defaults: Answers;
  /** Bounds of the `days` question. */
  days?: { min: number; max: number };
  /** What the workspace must have set up. */
  needs?: ReadonlyArray<"email" | "chat" | "interviewType">;
  /** The step writes to the candidate. */
  candidateFacing?: true;
};

export const RECIPES: readonly Recipe[] = [
  { id: "assignApplications", category: "applications", questions: ["jobId", "pool"], defaults: { pool: "job_team" } },
  { id: "announceApplications", category: "applications", questions: ["jobId"], defaults: {}, needs: ["chat"] },
  {
    id: "idleApplications",
    category: "applications",
    questions: ["jobId", "stageKind", "days", "who"],
    defaults: { stageKind: "", days: 5, who: "job_team" },
    days: { min: 1, max: 90 },
  },
  {
    id: "schedulingLink",
    category: "interviews",
    questions: ["jobId", "stageKind", "interviewTypeId"],
    defaults: { stageKind: "interview" },
    needs: ["email", "interviewType"],
    candidateFacing: true,
  },
  {
    id: "panelFeedback",
    category: "interviews",
    questions: ["jobId", "days"],
    defaults: { days: 2 },
    days: { min: 1, max: 60 },
  },
  {
    id: "overdueFeedback",
    category: "interviews",
    questions: ["jobId", "days", "who"],
    defaults: { days: 1, who: "job_team" },
    days: { min: 0, max: 30 },
  },
  { id: "noShow", category: "interviews", questions: ["jobId", "assigneeId"], defaults: {} },
  {
    id: "offerExpiring",
    category: "offers",
    questions: ["jobId", "days", "who"],
    defaults: { days: 2, who: "job_team" },
    days: { min: 1, max: 30 },
  },
  { id: "hireNotice", category: "offers", questions: ["jobId", "who"], defaults: { who: "job_team" } },
  {
    id: "overdueDocuments",
    category: "applications",
    questions: ["jobId", "days", "who"],
    defaults: { days: 1, who: "job_team" },
    days: { min: 0, max: 30 },
  },
];

export const recipeById = (id: string): Recipe | undefined => RECIPES.find((recipe) => recipe.id === id);

/** What still has to be answered before the recipe says something complete. */
export function unanswered(recipe: Recipe, answers: Answers): Question[] {
  return recipe.questions.filter((question) => {
    if (question === "interviewTypeId") return !answers.interviewTypeId;
    if (question === "days") {
      const { min, max } = recipe.days!;
      return !Number.isInteger(answers.days) || answers.days! < min || answers.days! > max;
    }
    if (question === "who") return !answers.who || (answers.who === "members" && !answers.members?.length);
    if (question === "pool") return !answers.pool || (answers.pool === "members" && !answers.members?.length);
    return false;
  });
}
