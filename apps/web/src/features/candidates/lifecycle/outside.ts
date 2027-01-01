import { excludedFromAll, type CandidateLifecycle } from "./contract";

const STAFF = excludedFromAll("teammate or instance data, not a candidate's");
const CONFIG = excludedFromAll("workspace configuration");

/**
 * Tables the schema guard finds by a column name (an address, an owner or
 * resource type) that do not hold a candidate's data.
 */
export const outsideLifecycle: CandidateLifecycle = {
  domain: "outside",
  tables: {
    user: STAFF,
    invitation: STAFF,
    deployment_bootstrap: STAFF,
    interviewer_availability: STAFF,
    scheduled_reports: STAFF,
    organization: CONFIG,
    workspace_settings: CONFIG,
  },
};
