import type { ApiScope } from "@harly/api";

/** What each scope lets a key do. A new scope does not compile without one. */
export const SCOPE_DESCRIPTIONS: Record<ApiScope, string> = {
  "jobs:read": "Read jobs, their rejection reasons and criteria. A publishable key may hold it.",
  "jobs:write": "Create and change jobs. Also covers publishing and deleting for keys that hold it.",
  "jobs:publish": "Publish and close jobs.",
  "jobs:delete": "Delete jobs.",
  "candidates:read": "Read candidates.",
  "candidates:write": "Create and change candidates.",
  "candidates:delete": "Delete candidates and their personal data.",
  "applications:read": "Read applications and their answers.",
  "applications:write": "Create, move and change applications. A publishable key may hold it, to apply.",
  "applications:reject": "Reject applications.",
  "applications:hire": "Mark applications as hired.",
  "interviews:read": "Read interviews, invitations and interview types.",
  "interviews:write": "Schedule, change and cancel interviews and invitations.",
  "offers:read": "Read offers.",
  "offers:write": "Draft, send and withdraw offers.",
  "offers:decide": "Record that an offer was accepted or declined.",
  "offers:approve": "Approve or refuse an offer awaiting approval.",
  "scorecards:read": "Read interview feedback.",
  "scorecards:write": "Submit interview feedback.",
  "tasks:read": "Read tasks.",
  "tasks:write": "Create and change tasks and follow-ups.",
  "notes:read": "Read notes on candidates.",
  "notes:write": "Write notes on candidates.",
  "tags:read": "Read candidate tags and filter by them.",
  "tags:write": "Add and remove candidate tags.",
  "stages:read": "Read pipeline stages.",
  "stages:write": "Change pipeline stages.",
  "activity:read": "Read the activity log and survey results.",
  "pool:read": "Read the talent pool.",
  "pool:write": "Add to and remove from the talent pool.",
  "files:read": "Download candidate files.",
  "files:write": "Upload candidate files.",
  "members:read": "List workspace members.",
  "hiring_team:read": "Read the hiring team of a job.",
  "hiring_team:write": "Change the hiring team of a job.",
  "webhooks:read": "Read webhook endpoints and deliveries.",
  "webhooks:write": "Create, change and replay webhooks.",
  "webhooks:manage": "Older scope that covers both webhook scopes.",
  "api_keys:read": "List API keys.",
  "api_keys:write": "Create, rotate and revoke API keys.",
  "automations:read": "Read automations and their runs.",
  "automations:write": "Operate automations: retry, cancel, import, duplicate and transfer.",
};

/**
 * Scopes an operation asks for only in some requests, on top of those of its
 * contract. `openapi.test.ts` reads the route files and fails when a route asks
 * for a scope that neither lists.
 */
export const CONDITIONAL_SCOPES: Record<string, { scope: ApiScope; when: string }[]> = {
  listCandidates: [{ scope: "tags:read", when: "The `tag` filter is used." }],
  createJob: [{ scope: "jobs:publish", when: "The job is created with status `open`." }],
  updateJob: [{ scope: "jobs:publish", when: "The status is set to `open`." }],
  moveApplication: [
    { scope: "applications:hire", when: "The target stage marks the application as hired." },
    { scope: "applications:reject", when: "The target stage rejects the application." },
  ],
};
