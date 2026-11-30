import { describe, expect, it, vi } from "vitest";

// The registries import the real server actions; keep the auth/config
// bootstrap out of this pure test, like the MCP registry test does.
vi.mock("@/lib/auth", () => ({ auth: { api: {} } }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined }),
}));

import { API_SCOPE_PERMISSION } from "@/features/developers/api-key-permissions";
import { permissionForTransition } from "@/features/applications/transitions";
import { ACTION_TOOL_REGISTRY, listAutomationToolManifests } from "@/features/automations/registry";
import { ACTION_TOOL_MANIFESTS_V2 } from "@/features/automations/tool-manifests-v2";
import { AGENT_WRITE_TOOL_PERMISSIONS } from "@/lib/ai/agent/tool-permissions";
import { MCP_TOOLS } from "@/lib/mcp/tools";
import { apiContracts } from "@/server/api/contracts/registry";

import {
  OPERATION_PERMISSIONS,
  operationPermission,
  type OperationKey,
} from "./operation-permissions";
import { PERMISSIONS } from "./permissions";

/**
 * One table, every surface. A role that may "reject a candidate" may do it from
 * the dashboard, the API, an MCP client, the AI assistant and an automation, and
 * nothing else may.
 */

const REST: Record<string, OperationKey> = {
  createJob: "job.create",
  updateJob: "job.update",
  publishJob: "job.publish",
  closeJob: "job.close",
  deleteJob: "job.delete",
  createCandidate: "candidate.create",
  updateCandidate: "candidate.update",
  deleteCandidate: "candidate.delete",
  moveApplication: "application.move",
  rejectApplication: "application.reject",
  hireApplication: "application.hire",
  createInterview: "interview.schedule",
  createScorecard: "scorecard.submit",
  createOffer: "offer.create",
  sendOffer: "offer.send",
  decideOfferApproval: "offer.approve",
  decideOffer: "offer.decide",
  withdrawOffer: "offer.withdraw",
};

const MCP: Record<string, OperationKey> = {
  jobs_create: "job.create",
  jobs_publish: "job.publish",
  jobs_close: "job.close",
  jobs_trash: "job.delete",
  candidates_create: "candidate.create",
  candidates_trash: "candidate.delete",
  applications_move_stage: "application.move",
  applications_reject: "application.reject",
  applications_set_status: "application.hire",
  interviews_schedule: "interview.schedule",
  scorecards_submit: "scorecard.submit",
  offers_create: "offer.create",
  offers_send: "offer.send",
  offers_decide_approval: "offer.approve",
  offers_record_decision: "offer.decide",
  offers_withdraw: "offer.withdraw",
  messages_send_email: "email.send",
};

const AI: Record<string, OperationKey> = {
  createJob: "job.create",
  moveCandidateStage: "application.move",
  rejectCandidate: "application.reject",
  createOffer: "offer.create",
  sendOffer: "offer.send",
  decideOffer: "offer.decide",
  scheduleInterview: "interview.schedule",
  createScorecard: "scorecard.submit",
  sendCandidateEmail: "email.send",
};

const AUTOMATION: Record<string, OperationKey> = {
  move_stage: "application.move",
  set_status: "application.hire",
  schedule_interview: "interview.schedule",
  create_offer: "offer.create",
  send_offer: "offer.send",
  send_email: "email.send",
  send_booking_link: "email.send",
};

describe("operation permission table", () => {
  it("names real permissions", () => {
    for (const permission of Object.values(OPERATION_PERMISSIONS)) {
      expect(PERMISSIONS).toContain(permission);
    }
  });

  it("covers the operations hiring teams care about", () => {
    expect(Object.keys(OPERATION_PERMISSIONS).sort()).toEqual(
      [
        ...new Set([
          ...Object.values(REST),
          ...Object.values(MCP),
          ...Object.values(AI),
          ...Object.values(AUTOMATION),
          "job.update",
          "candidate.update",
        ]),
      ].sort(),
    );
  });
});

describe("REST v1 uses the table", () => {
  for (const [operationId, operation] of Object.entries(REST)) {
    it(`${operationId} needs ${operation}`, () => {
      const contract = apiContracts.find((candidate) => candidate.operationId === operationId);
      expect(contract, operationId).toBeDefined();
      expect(contract!.operation).toBe(operation);
      // The scope a key holds must stand for the same permission as the table,
      // so minting and calling agree. Creating a job needs the table's
      // `jobs:create` on top of the `jobs:write` scope.
      if (operation !== "job.create") {
        expect(API_SCOPE_PERMISSION[contract!.auth!.scopes[0]!]).toBe(operationPermission(operation));
      }
    });
  }
});

describe("MCP tools use the table", () => {
  for (const [name, operation] of Object.entries(MCP)) {
    it(`${name} needs ${operation}`, () => {
      const tool = MCP_TOOLS.find((candidate) => candidate.name === name);
      expect(tool, name).toBeDefined();
      expect(tool!.permission).toBe(operationPermission(operation));
    });
  }
});

describe("the AI assistant uses the table", () => {
  for (const [name, operation] of Object.entries(AI)) {
    it(`${name} needs ${operation}`, () => {
      expect(AGENT_WRITE_TOOL_PERMISSIONS[name as keyof typeof AGENT_WRITE_TOOL_PERMISSIONS]).toBe(
        operationPermission(operation),
      );
    });
  }
});

describe("automations use the table", () => {
  for (const [type, operation] of Object.entries(AUTOMATION)) {
    it(`${type} needs ${operation}, in the runtime and in the builder manifest`, () => {
      const runtime = ACTION_TOOL_REGISTRY[type as keyof typeof ACTION_TOOL_REGISTRY]?.get(1);
      expect(runtime?.requiresPermission, type).toBe(operationPermission(operation));
      const manifest = ACTION_TOOL_MANIFESTS_V2.find((candidate) => candidate.type === type);
      expect(manifest?.requiresPermission, type).toBe(operationPermission(operation));
      expect(manifest?.requiredPermissions).toEqual([operationPermission(operation)]);
    });
  }

  it("every builder manifest names the permission its runtime enforces", () => {
    const runtime = new Map(listAutomationToolManifests().map((tool) => [tool.type, tool]));
    for (const manifest of ACTION_TOOL_MANIFESTS_V2) {
      expect(manifest.requiresPermission, manifest.type).toBe(runtime.get(manifest.type)?.requiresPermission);
      expect(manifest.requiredPermissions, manifest.type).toEqual([manifest.requiresPermission]);
    }
  });
});

describe("the transition core uses the table", () => {
  it("derives the permission of each transition from it", () => {
    expect(permissionForTransition("move")).toBe(operationPermission("application.move"));
    expect(permissionForTransition("reject")).toBe(operationPermission("application.reject"));
    expect(permissionForTransition("hire")).toBe(operationPermission("application.hire"));
  });
});
