import { describe, expect, it } from "vitest";
import { z } from "zod";

import { jsonSchema } from "./core";
import { apiContracts } from "./registry";

/**
 * The published contract of every operation that shipped in 0.6.4. New optional
 * query filters are the only change allowed; anything else breaks a client.
 */
const ADDED_QUERY_PARAMETERS: Record<string, string[]> = {
  listCandidates: ["email", "q", "updatedSince", "tag"],
  listApplications: ["updatedSince", "stageId", "candidateId"],
  listJobs: ["updatedSince"],
};

const ADDED_OPERATIONS = new Set<string>([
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
  "setFollowUp",
  "deleteFollowUp",
]);

function describeContract(contract: (typeof apiContracts)[number]) {
  const added = new Set(ADDED_QUERY_PARAMETERS[contract.operationId] ?? []);
  const unwrap = (value: unknown) =>
    (value as { schema?: z.ZodTypeAny }).schema ?? (value as z.ZodTypeAny);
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
      ? jsonSchema(unwrap(contract.requestBody))
      : null,
    responses: Object.fromEntries(
      Object.entries(contract.responses).map(([status, value]) => [
        status,
        jsonSchema(unwrap(value)),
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
