import { MANIFESTS } from "./catalog/generated/manifests";
import type { ActionType } from "./schema";

export type AutomationInputType =
  | "string"
  | "number"
  | "boolean"
  | "array"
  | "object";

export type AutomationResourceType =
  | "stage"
  | "member"
  | "email_template"
  | "document_template"
  | "document"
  | "webhook_secret"
  | "webhook_endpoint"
  | "interview"
  | "offer"
  | "cal_event_type"
  | "integration"
  | "job";

export type AutomationToolInputDescriptor = {
  name: string;
  type: AutomationInputType;
  required: boolean;
  description: string;
  enum?: readonly string[];
  format?: string; // e.g. "uuid", "email", "url", "iso_datetime", "iso_date", "template_string"
  maxLength?: number;
  supportsBinding: boolean;
  resourceType?: AutomationResourceType;
};

export type AutomationToolOutputDescriptor = {
  path: string;
  type: string;
  nullable: boolean;
  description: string;
};

export type AutomationToolSimulationContract = {
  mode: "stateful" | "fixture" | "unsupported";
  scenarios: readonly string[];
};

export type AutomationToolManifestV2 = {
  type: ActionType;
  version: number;
  label: string;
  description: string;
  category:
    | "candidate"
    | "documents"
    | "interviews"
    | "offers"
    | "tasks"
    | "messaging"
    | "integrations";
  effect: "internal_write" | "external_write";
  requiresPermission: string;
  requiredPermissions: readonly string[];
  integrationRequirements: readonly string[];
  targetPolicy: "trigger" | "trigger_or_override";
  targetFields: readonly ("applicationId" | "candidateId" | "jobId" | "interviewId" | "offerId")[];
  outputFields: readonly string[];
  inputs: readonly AutomationToolInputDescriptor[];
  outputs: readonly AutomationToolOutputDescriptor[];
  simulation: AutomationToolSimulationContract;
  examples: readonly {
    description: string;
    input: Record<string, unknown>;
  }[];
};

/** Generated from the files under `./catalog/actions`. */
export const ACTION_TOOL_MANIFESTS_V2: readonly AutomationToolManifestV2[] = MANIFESTS;

export function listAutomationToolManifestsV2(): readonly AutomationToolManifestV2[] {
  return ACTION_TOOL_MANIFESTS_V2;
}

export function getAutomationToolManifestV2(
  type: ActionType,
  version = 1,
): AutomationToolManifestV2 | undefined {
  return ACTION_TOOL_MANIFESTS_V2.find(
    (manifest) => manifest.type === type && manifest.version === version,
  );
}
