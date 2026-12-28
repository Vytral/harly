/**
 * The named schemas of the OpenAPI document. A component is picked out of the
 * operation that answers it, and every place with the same shape then refers to
 * it, so a contract needs no second declaration.
 */

export type JsonSchema = Record<string, unknown>;

type Answers = (operationId: string) => JsonSchema;

const at = (schema: JsonSchema | undefined, ...path: string[]): JsonSchema => {
  let current: unknown = schema;
  for (const key of path) current = (current as JsonSchema | undefined)?.[key];
  if (!current) throw new Error(`OpenAPI component not found at ${path.join(".")}.`);
  return current as JsonSchema;
};

/** `data` of a successful answer, or one element of it for a list. */
const data = (operationId: string) => (answers: Answers) => at(answers(operationId), "properties", "data");
const item = (operationId: string) => (answers: Answers) => at(data(operationId)(answers), "items");

export const COMPONENTS: Record<string, (answers: Answers, errors: Answers) => JsonSchema> = {
  ErrorResponse: (_, errors) => errors("getJob"),
  Error: (_, errors) => at(errors("getJob"), "properties", "error"),
  ResponseMeta: (answers) => at(answers("listJobs"), "properties", "meta"),
  Pagination: (answers) => at(answers("listJobs"), "properties", "meta", "properties", "pagination"),
  Job: item("listJobs"),
  JobStage: item("listJobStages"),
  Criterion: (answers) => at(data("saveJobCriteriaDraft")(answers), "properties", "criteria", "items"),
  CriteriaState: data("getJobCriteria"),
  Candidate: item("listCandidates"),
  CandidateNote: item("listCandidateNotes"),
  CandidateTag: item("listCandidateTags"),
  CandidateFile: item("listCandidateFiles"),
  Communication: item("listCandidateCommunications"),
  CandidateRequest: item("listCandidateRequests"),
  Application: item("listApplications"),
  ApplicationAnswers: data("getApplicationAnswers"),
  CandidateEmail: (answers) => at(data("moveApplication")(answers), "properties", "candidateEmail"),
  ChangedApplication: data("moveApplication"),
  Interview: item("listInterviews"),
  InterviewInvitation: item("listInterviewInvitations"),
  InterviewTemplate: item("listInterviewTemplates"),
  Offer: item("listOffers"),
  Scorecard: item("listScorecards"),
  Task: item("listTasks"),
  FollowUp: data("setFollowUp"),
  ActivityEvent: item("listActivityEvents"),
  PoolEntry: item("listPoolEntries"),
  Member: item("listMembers"),
  HiringTeamMember: item("listHiringTeam"),
  RejectionReason: item("listRejectionReasons"),
  ApiKey: item("listApiKeys"),
  Webhook: item("listWebhooks"),
  WebhookDelivery: item("listWebhookDeliveries"),
  WebhookDeliveryAttempt: item("listWebhookDeliveryAttempts"),
  Automation: data("getAutomation"),
  AutomationRun: item("listAutomationRuns"),
  JobEmailPolicy: data("getJobEmailPolicy"),
  JobTeamNotices: data("getJobTeamNotices"),
};

/** Key order does not change what a schema means. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value !== "object" || value === null) return JSON.stringify(value) ?? "null";
  return `{${Object.keys(value)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonical((value as JsonSchema)[key])}`)
    .join(",")}}`;
}

/** Replaces each occurrence of a named shape, inside components too, by a `$ref`. */
export function namedSchemas(shapes: Record<string, JsonSchema>) {
  const names = new Map<string, string>();
  for (const [name, shape] of Object.entries(shapes)) {
    const key = canonical(shape);
    const taken = names.get(key);
    if (taken) throw new Error(`OpenAPI components ${taken} and ${name} are the same schema.`);
    names.set(key, name);
  }
  const refer = (value: unknown, self?: string): unknown => {
    if (Array.isArray(value)) return value.map((entry) => refer(entry));
    if (typeof value !== "object" || value === null) return value;
    const name = names.get(canonical(value));
    if (name && name !== self) return { $ref: `#/components/schemas/${name}` };
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, refer(child)]));
  };
  return {
    refer,
    schemas: Object.fromEntries(
      Object.entries(shapes).map(([name, shape]) => [name, refer(shape, name)]),
    ),
  };
}
