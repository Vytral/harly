import { describe, expect, it } from "vitest";
import { z } from "zod";

import { jsonSchema } from "./core";
import { apiContracts } from "./registry";

/**
 * The published contract of every operation that shipped in 0.6.4. New optional
 * query filters are the only change allowed; anything else breaks a client.
 */
const ADDED_QUERY_PARAMETERS: Record<string, string[]> = {
  listCandidates: [
    "email", "q", "updatedSince", "tag",
    "job", "dept", "role", "stageKind", "stage", "status", "owner", "source", "tagMode", "skill", "reason",
    "appliedFrom", "appliedTo", "stageDaysOver", "contactedBefore", "followUp", "inPool", "referred", "mine",
    "stalled", "sort", "search",
  ],
  listApplications: ["updatedSince", "stageId", "candidateId", "stageKind", "ownerId", "appliedAfter"],
  listTasks: ["kind", "due"],
  listJobs: ["updatedSince"],
};

const ADDED_OPERATIONS = new Set<string>([
  "getCandidateSurveySummary",
  "getCandidateFileContent",
  "uploadCandidateFile",
  "getApplicationAnswers",
  "listMembers",
  "listHiringTeam",
  "putHiringTeamMember",
  "removeHiringTeamMember",
  "listRejectionReasons",
  "getJobCriteria",
  "saveJobCriteriaDraft",
  "publishJobCriteria",
  "listCandidateRequests",
  "decideCandidateRequest",
  "listImports",
  "getImport",
  "getApplicationEvaluation",
  "listFeedbackRequests",
  "remindFeedbackRequest",
  "listHiringDecisions",
  "setFollowUp",
  "deleteFollowUp",
  "getJobEmailPolicy",
  "updateJobEmailPolicy",
  "updateStageEmailPolicy",
  "cancelCandidateEmail",
  "getJobTeamNotices",
  "updateStageTeamNotice",
  "listCandidateCommunications",
  "listAutomations",
  "listAllAutomationRuns",
  "bulkRetryAutomationRuns",
  "acknowledgeAutomationRuns",
  "importAutomation",
  "getAutomation",
  "listAutomationVersions",
  "compareAutomationVersions",
  "exportAutomation",
  "duplicateAutomation",
  "transferAutomation",
  "explainAutomationNotRun",
  "dryRunAutomation",
  "listAutomationRuns",
  "getAutomationRun",
  "retryAutomationRun",
  "cancelAutomationRun",
]);

/** The optional candidate email choice and its answer, on operations that already existed. */
const TAKES_EMAIL_CHOICE = new Set([
  "createApplication",
  "bulkCreateApplications",
  "moveApplication",
  "rejectApplication",
  "hireApplication",
  "assignPoolEntry",
  "decideOffer",
  "archiveJobStage",
]);
const ADDED_PROPERTIES = new Set(["notifyCandidate", "candidateEmail"]);
/** What the candidate object gained. Response fields only. */
const CANDIDATE_OPERATIONS = new Set(["listCandidates", "createCandidate", "getCandidate", "updateCandidate"]);
const CANDIDATE_PROPERTIES = new Set(["availability", "talentConsentExpiresAt"]);

function withoutCandidateFields(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.filter((item) => !CANDIDATE_PROPERTIES.has(item as string)).map(withoutCandidateFields);
  }
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !CANDIDATE_PROPERTIES.has(key))
      .map(([key, child]) => [key, withoutCandidateFields(child)]),
  );
}
/** Refusals that can only follow from the added field. */
const ADDED_STATUSES: Record<string, string[]> = { rejectApplication: ["422"] };

function withoutAdded(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutAdded);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [
      key,
      key === "properties"
        ? Object.fromEntries(
            Object.entries(child as object)
              .filter(([name]) => !ADDED_PROPERTIES.has(name))
              .map(([name, property]) => [name, withoutAdded(property)]),
          )
        : withoutAdded(child),
    ]),
  );
}

function describeContract(contract: (typeof apiContracts)[number]) {
  const added = new Set(ADDED_QUERY_PARAMETERS[contract.operationId] ?? []);
  const unwrap = (value: unknown) =>
    (value as { schema?: z.ZodTypeAny }).schema ?? (value as z.ZodTypeAny);
  const shape = (schema: z.ZodTypeAny) =>
    TAKES_EMAIL_CHOICE.has(contract.operationId)
      ? withoutAdded(jsonSchema(schema))
      : jsonSchema(schema);
  return {
    method: contract.method,
    path: contract.path,
    auth: contract.auth ?? null,
    operation: contract.operation ?? null,
    access: contract.access,
    idempotent: contract.idempotent ?? false,
    parameters: Object.fromEntries(
      Object.entries(contract.parameters ?? {}).map(([location, schema]) => [
        location,
        Object.fromEntries(
          Object.entries(schema.shape)
            .filter(([name]) => location !== "query" || !added.has(name))
            .map(([name, field]) => [
              name,
              {
                optional: (field as z.ZodTypeAny).safeParse(undefined).success,
                schema: jsonSchema(field as z.ZodTypeAny),
              },
            ]),
        ),
      ]),
    ),
    requestBody: contract.requestBody
      ? shape(unwrap(contract.requestBody))
      : null,
    responses: Object.fromEntries(
      Object.entries(contract.responses)
        .filter(([status]) => !ADDED_STATUSES[contract.operationId]?.includes(status))
        .map(([status, value]) => [
          status,
          CANDIDATE_OPERATIONS.has(contract.operationId)
            ? withoutCandidateFields(shape(unwrap(value)))
            : shape(unwrap(value)),
        ]),
    ),
  };
}

describe("v1 contracts stay compatible", () => {
  it("keeps every existing operation unchanged", async () => {
    const existing = Object.fromEntries(
      apiContracts
        .filter((contract) => !ADDED_OPERATIONS.has(contract.operationId))
        .map((contract) => [contract.operationId, describeContract(contract)])
        .sort(([a], [b]) => String(a).localeCompare(String(b))),
    );
    await expect(`${JSON.stringify(existing, null, 2)}\n`).toMatchFileSnapshot(
      "./__snapshots__/v1-contracts.json",
    );
  });
});
