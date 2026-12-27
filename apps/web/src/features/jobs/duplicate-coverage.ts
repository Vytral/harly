/**
 * What duplicating a job does with everything the schema ties to a job. A test
 * reads the schema and fails for a table or column that is not decided here.
 */

/** Columns of `jobs` the copy takes from the original as they are. */
export const COPIED_JOB_COLUMNS = [
  "location",
  "employmentType",
  "workplaceType",
  "description",
  "sector",
  "experienceLevel",
  "education",
  "evaluationMode",
  "keywords",
  "salaryMin",
  "salaryMax",
  "currency",
  "salaryPeriod",
  "officeAddress",
  "officeLat",
  "officeLng",
  "officePhotos",
  "jobLocationCountry",
  "jobLocationRegion",
  "remoteEligibleCountries",
  "openings",
  "applicationConfig",
  "boardConfig",
  "stageEmailMode",
  "interviewTemplateId",
] as const;

export const UNCOPIED_JOB_COLUMNS: Record<string, string> = {
  id: "new",
  workspaceId: "set by the new job",
  title: "suffixed, or the one asked for",
  slug: "new",
  department: "set from the original through the department list",
  contentSections: "written when the job is created, with the legacy text folded in",
  requirements: "legacy text, folded into contentSections",
  benefits: "legacy text, folded into contentSections",
  status: "the copy is a draft",
  publishedAt: "the copy is not published",
  validThrough: "scheduled closing belongs to one publication",
  closedAt: "history",
  closedReason: "history",
  deletedAt: "history",
  createdById: "whoever duplicates",
  createdAt: "new",
  updatedAt: "new",
};

export const COPIED_STAGE_COLUMNS = [
  "workspaceId",
  "name",
  "publicName",
  "color",
  "order",
  "kind",
  "slaDays",
  "emailConfig",
  "emailMode",
  // Without the people it names: see `duplicate.ts`.
  "teamNotice",
  "candidateNextStep",
  "candidateResponseDays",
  "interviewTemplateId",
] as const;

export const UNCOPIED_STAGE_COLUMNS: Record<string, string> = {
  id: "new",
  jobId: "the new job",
  archivedAt: "retired stages are history and are not copied",
  createdAt: "new",
  updatedAt: "new",
};

/** Tables that point at a job or a stage. `true` is copied. */
export const JOB_TABLES: Record<string, true | string> = {
  job_stages: true,
  application_questions: true,
  document_requirements: true,
  interview_kits: true,
  evaluation_rubrics: true,
  job_hiring_team: "people",
  job_approval_requests: "approval history",
  applications: "people",
  application_stage_history: "history",
  application_drafts: "people",
  candidate_referrals: "people",
  pool_entries: "people",
  interviews: "people",
  interview_invitations: "links sent to people",
  scorecards: "people",
  offers: "people",
  tasks: "work about the original",
  subscriptions: "teammates' follow choices",
  team_email_queue: "queued notices",
  ai_evaluations: "scores of the original's applicants",
  evaluation_jobs: "queued work",
  evaluation_runs: "history",
  job_embeddings: "derived, rebuilt for the new job",
  ai_usage_events: "history",
  candidate_survey_responses: "history",
};
