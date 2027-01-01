"use server";

import { HIDDEN_EVALUATION_NOTE, hiddenScoreApplicationIds } from "@/features/evaluations/blind";
import { loadScoreFacts } from "@/features/evaluations/score-facts";
import { resolveSearchActor } from "@/features/search/workspace-search";
import { coverageFields } from "@/lib/evaluation/score-facts";
import { z } from "zod";
import { revalidatePath } from "next/cache";
import { and, desc, eq, isNull } from "drizzle-orm";
import {
  aiEvaluations,
  applications,
  candidates,
  db,
  jobStages,
  jobs,
  offers,
  tasks,
} from "@harly/db";

import { PRIVATE_TEXT_REFUSAL, toolRepeatsPrivateText } from "@/features/evaluations/private-text";
import { shareableEvaluationText } from "@/features/evaluations/shareable-text";
import { getWorkspaceContextOrNull } from "@/features/workspaces/context";
import { isDemoBlockedAgentTool } from "@/lib/ai/demo";
import {
  moveApplicationStage,
  updateApplicationStatus,
} from "@/features/pipeline/actions";
import { rejectionReasonLabels } from "@/features/rejection-reasons/data";
import {
  LEGACY_REJECTION_REASON_CODE,
  rejectionReasonLabel,
} from "@/features/rejection-reasons/shared";
import {
  completeMyOpenTasks,
  createTask,
  deleteTask,
  updateTask,
} from "@/features/tasks/actions";
import {
  createCandidateNote,
  addCandidateTag,
  createScorecard,
  sendCandidateMessage,
} from "@/features/candidates/actions";
import {
  bulkGenerateAiEvaluationsForJobAction,
  generateAiEvaluationAction,
} from "@/features/candidates/ai-actions";
import { createOffer, sendOffer, decideOffer } from "@/features/offers/actions";
import {
  scheduleInterview,
  setInterviewStatus,
} from "@/features/interviews/actions";
import {
  addToPoolAction,
  assignFromPoolToJobAction,
} from "@/features/pool/actions";
import { isAgentWriteTool, type AgentWriteTool } from "./write-tool-names";
import { AGENT_WRITE_TOOL_PERMISSIONS } from "./tool-permissions";
import { createJobForApi } from "@/features/jobs/service";
import { getApplicationForApi } from "@/features/applications/service";
import { isUnrestrictedScope, taskScopeSql, type WorkspaceSearchActor } from "@/features/search/scope";
import {
  getCurrentPermissions,
  getActorPermissions,
  getRolePolicy,
  requireApplicationPermission,
  requireCandidatePermission,
  requireInterviewPermission,
  requireJobPermission,
  requireOfferPermission,
  requirePermission,
} from "@/features/workspaces/permissions-server";
import { logAuditEvent } from "@/lib/audit-log";
import {
  getAgentActionReceipt,
  parseAgentActionUndo,
  reserveAgentAction,
  type ActionReceiptResult,
} from "./action-receipts";
import { verifyInterviewOutcome } from "./interview-outcome";
import {
  applyAutomationProposal,
  createAutomationProposalPreviewToken,
  getAutomationProposal,
  verifyAutomationProposalPreviewToken,
} from "@/features/automations/ai-proposals";
import { semanticGraphHash } from "@/features/automations/definition/hash";
import { proposalLifecycleStage } from "@/features/automations/lifecycle-status";
import { replayRunFromStep } from "@/features/automations/data";
import { retryRun } from "@/features/automations/activity/retry";
import { resolveWorkflowUncertain } from "@/features/automations/runtime/worker";
import { jsonValueSchema } from "@/features/automations/definition/schema-v2";
import { getAutomationToolManifestV2 } from "@/features/automations/registry";
import { createLogger } from "@/lib/logger";

const log = createLogger("ai-write-actions");

/**
 * Central dispatcher for Harly AI WRITE actions.
 *
 * Each write tool the agent can propose has NO server-side `execute` (see
 * write-tools.ts). The model emits the call, the panel renders a confirm card,
 * and on confirm the client calls `confirmAgentWriteAction(tool, input)` which
 * validates the input and runs the real, already-permission-checked server
 * action under the user's session.
 *
 * Adding a new write tool = add a zod schema + a handler entry here, and a tool
 * definition in write-tools.ts. The panel UI needs no change.
 */

type WriteResult = ActionReceiptResult;

/**
 * The record ids a write result names, for the receipt feed. A restricted caller
 * sees a receipt's message only when every id it names is inside their scope, so
 * each write declares the records it changed. Empty ids are dropped.
 */
function recordTargets(
  targets: Record<string, string | null | undefined>,
): Record<string, string> {
  const named: Record<string, string> = {};
  for (const [key, value] of Object.entries(targets)) {
    if (typeof value === "string" && value.length > 0) named[key] = value;
  }
  return named;
}

export type AgentWritePreview = {
  ok: boolean;
  canonical?: boolean;
  title: string;
  details: Array<{ label: string; value: string }>;
  automationChanges?: Array<{ kind: string; id: string; title?: string }>;
  automationSimulation?: {
    status: string;
    coveragePercent: number;
    uncoveredNodeCount: number;
  };
  automationCoverage?: Array<{
    nodeId: string;
    level: string;
    covered: boolean;
  }>;
  automationRequirements?: {
    permissions: string[];
    integrations: string[];
    resources: string[];
  };
  /** Canonical UI lifecycle stage of the proposal (§12.14). */
  automationLifecycle?: {
    stage: string;
    reason: string;
  };
  error?: string;
  /** Short-lived server-bound confirmation credential for automation apply. */
  previewToken?: string;
};

function detail(
  label: string,
  value: unknown,
): Array<{ label: string; value: string }> {
  return typeof value === "string" && value.trim()
    ? [{ label, value: value.trim() }]
    : [];
}

/**
 * Resolve confirmation copy from the same workspace-scoped records that the
 * eventual mutation uses. Model-provided labels are never sufficient proof of
 * the resource shown to the user.
 */
async function resolveAgentWritePreview(
  tool: AgentWriteTool,
  input: Record<string, unknown>,
  workspaceId: string,
  actorId: string,
): Promise<AgentWritePreview> {
  if (tool === "applyAutomationProposal") {
    const proposalId = typeof input.proposalId === "string" ? input.proposalId : "";
    const proposal = await getAutomationProposal({
      workspaceId,
      actorId,
      proposalId,
    });
    const stageFor = (
      simulationStatus: "verified" | "partial" | "failed" | null,
    ) => proposalLifecycleStage({
      status: proposal.status,
      issuesCount: proposal.issues.length,
      simulationStatus,
    });
    if (proposal.status !== "prepared") {
      return {
        ok: false,
        title: "Automation proposal unavailable",
        details: [],
        error: "This automation proposal is no longer available to apply.",
        automationLifecycle: stageFor(proposal.simulation?.status ?? null),
      };
    }
    if (proposal.issues.length > 0) {
      return {
        ok: false,
        title: "Automation proposal needs fixes",
        details: [
          ...detail("Automation", proposal.name),
          ...detail("Validation issues", String(proposal.issues.length)),
        ],
        error: "Resolve the proposal validation issues before applying it.",
        automationLifecycle: stageFor(null),
      };
    }
    const simulation = proposal.simulation;
    const testStatus = simulation
      ? `${simulation.status} (${simulation.coveragePercent}% branch coverage)`
      : "Not tested";
    if (!simulation) {
      return {
        ok: false,
        title: "Automation proposal not simulated",
        details: [
          ...detail("Automation", proposal.name),
          ...detail("Simulation", testStatus),
        ],
        error: "Simulate this proposal before applying it.",
        automationLifecycle: stageFor(null),
      };
    }
    if (simulation.status === "failed") {
      return {
        ok: false,
        title: "Automation proposal simulation failed",
        details: [
          ...detail("Automation", proposal.name),
          ...detail("Simulation", testStatus),
          ...detail("Uncovered nodes", String(simulation.uncoveredNodeIds.length)),
        ],
        error: "Fix the reported branch failures and simulate again before applying.",
        automationLifecycle: stageFor("failed"),
      };
    }
    if (simulation.graphHash !== semanticGraphHash(proposal.graph)) {
      return {
        ok: false,
        title: "Automation proposal simulation is stale",
        details: [
          ...detail("Automation", proposal.name),
          ...detail("Simulation", testStatus),
        ],
        error: "This proposal's graph changed since it was last simulated. Simulate it again before applying.",
        automationLifecycle: stageFor(simulation.status),
      };
    }

    // Recruiter-facing change summary: node steps only (edges and metadata
    // renames are wiring noise). Titles come from the proposed graph so the
    // card reads "Send rejection email", not "node added: send-rejection-email".
    const humanizeStepId = (value: string): string =>
      value
        .replaceAll("_", " ")
        .replaceAll("-", " ")
        .replace(/\s+/g, " ")
        .trim()
        .replace(/^./, (first) => first.toUpperCase());
    const stepTitleFor = (nodeId: string): string => {
      const node = proposal.graph.nodes.find((candidate) => candidate.id === nodeId) as
        | { name?: unknown; actionType?: unknown }
        | undefined;
      const name = typeof node?.name === "string" ? node.name.trim() : "";
      if (name) return name;
      const actionType = typeof node?.actionType === "string" ? node.actionType : "";
      if (actionType) return humanizeStepId(actionType);
      return humanizeStepId(nodeId);
    };
    const nodeChanges = proposal.diff.filter((change) =>
      change.kind.startsWith("node_"),
    );
    const addedSteps = nodeChanges.filter((change) => change.kind === "node_added").length;
    const changedSteps = nodeChanges.filter((change) => change.kind === "node_changed").length;
    const removedSteps = nodeChanges.filter((change) => change.kind === "node_removed").length;
    const changeSummary =
      nodeChanges.length === 0
        ? "No step changes"
        : [
            addedSteps > 0 ? `${addedSteps} added` : null,
            changedSteps > 0 ? `${changedSteps} changed` : null,
            removedSteps > 0 ? `${removedSteps} removed` : null,
          ]
            .filter((fragment): fragment is string => Boolean(fragment))
            .join(", ");

    return {
      ok: true,
      canonical: true,
      title: "Apply automation proposal",
      details: [
        ...detail("Automation", proposal.name),
        ...detail("Steps", changeSummary),
        ...detail("Test result", testStatus),
      ],
      automationChanges: nodeChanges.slice(0, 100).map((change) => ({
        kind: change.kind,
        id: change.id,
        title: stepTitleFor(change.id),
      })),
      automationLifecycle: stageFor(simulation.status),
      automationSimulation: {
        status: simulation.status,
        coveragePercent: simulation.coveragePercent,
        uncoveredNodeCount: simulation.uncoveredNodeIds.length,
      },
      automationCoverage: proposal.graph.nodes.map((node) => ({
        nodeId: node.id,
        level: simulation.nodeCoverageLevels?.[node.id] ?? "uncovered",
        covered: simulation.coveredNodeIds.includes(node.id),
      })),
      automationRequirements: (() => {        const permissions = new Set<string>();
        const integrations = new Set<string>();
        const resources = new Set<string>();
        for (const node of proposal.graph.nodes) {
          if (node.type !== "action") continue;
          const manifest = typeof getAutomationToolManifestV2 === "function"
            ? getAutomationToolManifestV2(node.actionType, node.toolVersion)
            : null;
          if (!manifest) continue;
          manifest.requiredPermissions.forEach((value) => permissions.add(value));
          manifest.integrationRequirements.forEach((value) => integrations.add(value));
          manifest.inputs.forEach((input) => {
            if (input.resourceType) resources.add(input.resourceType);
          });
        }
        return {
          permissions: [...permissions].sort(),
          integrations: [...integrations].sort(),
          resources: [...resources].sort(),
        };
      })(),
      previewToken: createAutomationProposalPreviewToken({
        proposalId: proposal.id,
        graphHash: simulation.graphHash,
      }),
    };
  }
  if (
    tool === "moveCandidateStage" ||
    tool === "rejectCandidate" ||
    tool === "generateCandidateScore" ||
    tool === "scheduleInterview" ||
    tool === "createOffer"
  ) {
    const applicationId =
      typeof input.applicationId === "string" ? input.applicationId : "";
    const [application] = await db
      .select({
        candidateId: applications.candidateId,
        candidateFirstName: candidates.firstName,
        candidateLastName: candidates.lastName,
        jobTitle: jobs.title,
        jobId: applications.jobId,
        currentStageId: applications.currentStageId,
      })
      .from(applications)
      .innerJoin(
        candidates,
        and(
          eq(candidates.id, applications.candidateId),
          eq(candidates.workspaceId, workspaceId),
          isNull(candidates.deletedAt),
        ),
      )
      .innerJoin(
        jobs,
        and(
          eq(jobs.id, applications.jobId),
          eq(jobs.workspaceId, workspaceId),
          isNull(jobs.deletedAt),
        ),
      )
      .where(
        and(
          eq(applications.id, applicationId),
          eq(applications.workspaceId, workspaceId),
        ),
      )
      .limit(1);

    if (!application) {
      return {
        ok: false,
        title: "Action unavailable",
        details: [],
        error: "The selected application is no longer available.",
      };
    }

    const candidateName =
      `${application.candidateFirstName} ${application.candidateLastName}`.trim();
    if (tool === "generateCandidateScore") {
      return {
        ok: true,
        canonical: true,
        title: "Generate candidate evaluation",
        details: [
          ...detail("Candidate", candidateName),
          ...detail("Role", application.jobTitle),
          { label: "Data sent", value: "Resume and application answers" },
        ],
      };
    }

    if (tool === "scheduleInterview") {
      if (input.candidateId !== application.candidateId) {
        return {
          ok: false,
          title: "Action unavailable",
          details: [],
          error: "The candidate and application do not match.",
        };
      }
      return {
        ok: true,
        canonical: true,
        title: "Schedule interview",
        details: [
          ...detail("Candidate", candidateName),
          ...detail("Role", application.jobTitle),
          ...detail("When", input.scheduledAt),
          ...detail("Mode", input.mode),
        ],
      };
    }

    if (tool === "createOffer") {
      if (input.applicationId !== applicationId) {
        return {
          ok: false,
          title: "Action unavailable",
          details: [],
          error: "The offer and application do not match.",
        };
      }
      return {
        ok: true,
        canonical: true,
        title: "Create draft offer",
        details: [
          ...detail("Candidate", candidateName),
          ...detail("Role", application.jobTitle),
          ...detail("Offer title", input.title),
        ],
      };
    }

    if (tool === "rejectCandidate") {
      const [stage] = await db
        .select({ name: jobStages.name })
        .from(jobStages)
        .where(
          and(
            eq(jobStages.id, application.currentStageId),
            eq(jobStages.workspaceId, workspaceId),
          ),
        )
        .limit(1);
      return {
        ok: true,
        canonical: true,
        title: "Reject candidate",
        details: [
          ...detail("Candidate", candidateName),
          ...detail("Role", application.jobTitle),
          ...detail("Current stage", stage?.name),
          ...detail(
            "Reason",
            rejectionReasonLabel(
              typeof input.reasonCode === "string" && input.reasonCode.trim()
                ? input.reasonCode.trim()
                : LEGACY_REJECTION_REASON_CODE,
              await rejectionReasonLabels(workspaceId),
            ),
          ),
          ...detail("Note", input.note),
          ...detail(
            "Candidate email",
            input.sendEmail === true
              ? "The rejection email is sent now"
              : "No email is sent",
          ),
        ],
      };
    }

    const toStageId =
      typeof input.toStageId === "string" ? input.toStageId : "";
    const [toStage] = await db
      .select({ name: jobStages.name, jobId: jobStages.jobId })
      .from(jobStages)
      .where(
        and(
          eq(jobStages.id, toStageId),
          eq(jobStages.workspaceId, workspaceId),
          isNull(jobStages.archivedAt),
        ),
      )
      .limit(1);
    const [fromStage] = await db
      .select({ name: jobStages.name })
      .from(jobStages)
      .where(
        and(
          eq(jobStages.id, application.currentStageId),
          eq(jobStages.workspaceId, workspaceId),
        ),
      )
      .limit(1);
    if (!toStage || toStage.jobId !== application.jobId) {
      return {
        ok: false,
        title: "Action unavailable",
        details: [],
        error: "The destination stage is no longer available.",
      };
    }
    return {
      ok: true,
      canonical: true,
      title: "Move candidate",
      details: [
        ...detail("Candidate", candidateName),
        ...detail("Role", application.jobTitle),
        ...detail("From", fromStage?.name ?? "Current stage"),
        ...detail("To", toStage.name),
      ],
    };
  }

  if (tool === "bulkScoreJob") {
    const jobId = typeof input.jobId === "string" ? input.jobId : "";
    const [job] = await db
      .select({ title: jobs.title })
      .from(jobs)
      .where(and(eq(jobs.id, jobId), eq(jobs.workspaceId, workspaceId)))
      .limit(1);
    if (!job)
      return {
        ok: false,
        title: "Action unavailable",
        details: [],
        error: "The selected job is no longer available.",
      };
    return {
      ok: true,
      canonical: true,
      title: "Evaluate applicants",
      details: [
        ...detail("Role", job.title),
        { label: "Scope", value: "All currently unscored applicants" },
        { label: "Data sent", value: "Resumes and application answers" },
      ],
    };
  }

  if (tool === "sendCandidateEmail") {
    const candidateId =
      typeof input.candidateId === "string" ? input.candidateId : "";
    const [candidate] = await db
      .select({
        firstName: candidates.firstName,
        lastName: candidates.lastName,
        email: candidates.email,
      })
      .from(candidates)
      .where(
        and(
          eq(candidates.id, candidateId),
          eq(candidates.workspaceId, workspaceId),
          isNull(candidates.deletedAt),
        ),
      )
      .limit(1);
    if (!candidate)
      return {
        ok: false,
        title: "Action unavailable",
        details: [],
        error: "The selected candidate is no longer available.",
      };
    return {
      ok: true,
      canonical: true,
      title: "Send candidate email",
      details: [
        ...detail("Candidate", `${candidate.firstName} ${candidate.lastName}`),
        ...detail("To", candidate.email),
        ...detail("Subject", input.subject),
      ],
    };
  }

  if (tool === "sendOffer" || tool === "decideOffer") {
    const offerId = typeof input.offerId === "string" ? input.offerId : "";
    const [offer] = await db
      .select({
        candidateFirstName: candidates.firstName,
        candidateLastName: candidates.lastName,
        jobTitle: jobs.title,
        status: offers.status,
      })
      .from(offers)
      .innerJoin(
        candidates,
        and(
          eq(candidates.id, offers.candidateId),
          eq(candidates.workspaceId, workspaceId),
          isNull(candidates.deletedAt),
        ),
      )
      .innerJoin(
        jobs,
        and(
          eq(jobs.id, offers.jobId),
          eq(jobs.workspaceId, workspaceId),
          isNull(jobs.deletedAt),
        ),
      )
      .where(and(eq(offers.id, offerId), eq(offers.workspaceId, workspaceId)))
      .limit(1);
    if (!offer)
      return {
        ok: false,
        title: "Action unavailable",
        details: [],
        error: "The selected offer is no longer available.",
      };
    return {
      ok: true,
      canonical: true,
      title: tool === "sendOffer" ? "Send offer" : "Record offer decision",
      details: [
        ...detail(
          "Candidate",
          `${offer.candidateFirstName} ${offer.candidateLastName}`,
        ),
        ...detail("Role", offer.jobTitle),
        ...detail("Current status", offer.status),
        ...(tool === "decideOffer" ? detail("Decision", input.decision) : []),
      ],
    };
  }

  return { ok: true, canonical: false, title: "Review action", details: [] };
}

const OUT_OF_SCOPE_MESSAGE = "The selected record is not available to you.";

type WriteCaller = { workspaceId: string; userId: string; roleKey: string };

/**
 * Whether a task is inside the caller's scope, by the same rule the task list
 * uses (taskScopeSql). A task that does not exist, or that the caller cannot
 * see, is not in scope.
 */
async function taskInCallerScope(caller: WriteCaller, taskId: string): Promise<boolean> {
  const policy = await getRolePolicy(caller.workspaceId, caller.roleKey);
  // An unrestricted caller sees every task in the workspace (no scope predicate).
  if (isUnrestrictedScope(policy.scope)) return true;
  const actor: WorkspaceSearchActor = {
    workspaceId: caller.workspaceId,
    userId: caller.userId,
    permissions: policy.permissions,
    scope: policy.scope,
  };
  try {
    const [row] = await db
      .select({ id: tasks.id })
      .from(tasks)
      .where(and(eq(tasks.workspaceId, caller.workspaceId), eq(tasks.id, taskId), taskScopeSql(actor)))
      .limit(1);
    return Boolean(row);
  } catch {
    return false;
  }
}

/**
 * Every record a write names must be inside the caller's role scope, judged
 * under the tool's own permission. Previews and confirmations both run this, so
 * a job-limited caller cannot read another job's candidate or job details from
 * a preview, and a crafted confirm call cannot write to one. Returns the
 * refusal message, or null when every named record is in scope.
 */
async function writeTargetRefusal(
  tool: AgentWriteTool,
  input: Record<string, unknown>,
  caller: WriteCaller,
): Promise<string | null> {
  const permission = AGENT_WRITE_TOOL_PERMISSIONS[tool];
  const idOf = (key: string): string | null => {
    const value = input[key];
    return typeof value === "string" && value.length > 0 ? value : null;
  };
  try {
    const applicationId = idOf("applicationId");
    if (applicationId) await requireApplicationPermission(permission, applicationId);
    const candidateId = idOf("candidateId");
    if (candidateId) await requireCandidatePermission(permission, candidateId);
    const jobId = idOf("jobId");
    if (jobId) await requireJobPermission(permission, jobId);
    const offerId = idOf("offerId");
    if (offerId) await requireOfferPermission(permission, offerId);
    const interviewId = idOf("interviewId");
    if (interviewId) await requireInterviewPermission(permission, interviewId);
  } catch {
    return OUT_OF_SCOPE_MESSAGE;
  }

  const taskId = idOf("taskId");
  if (taskId && !(await taskInCallerScope(caller, taskId))) return OUT_OF_SCOPE_MESSAGE;

  if (tool === "createJob") {
    // The agent cannot set a region, so a region-limited role would create a job
    // it cannot see; a department-limited role may only create in its departments.
    const policy = await getRolePolicy(caller.workspaceId, caller.roleKey);
    if (policy.scope.regions.length > 0) {
      return "Jobs can't be created from a role limited to specific regions.";
    }
    if (!isUnrestrictedScope(policy.scope) && policy.scope.departments.length > 0) {
      const department = typeof input.department === "string" ? input.department.trim().toLocaleLowerCase() : "";
      const allowed = policy.scope.departments.some(
        (name) => name.trim().toLocaleLowerCase() === department,
      );
      if (!allowed) return "New jobs must be in a department inside your scope.";
    }
  }
  return null;
}

export async function prepareAgentWriteAction(
  tool: string,
  rawInput: unknown,
): Promise<AgentWritePreview> {
  if (!isAgentWriteTool(tool)) {
    return {
      ok: false,
      title: "Action unavailable",
      details: [],
      error: "Unknown action.",
    };
  }
  const context = await getWorkspaceContextOrNull();
  if (!context) {
    return {
      ok: false,
      title: "Action unavailable",
      details: [],
      error: "Not signed in.",
    };
  }
  const requiredPermission = AGENT_WRITE_TOOL_PERMISSIONS[tool];
  if (requiredPermission) {
    const permissions = await getActorPermissions(
      context.organization.id,
      context.user.id,
    );
    if (!permissions.includes(requiredPermission)) {
      return {
        ok: false,
        title: "Action unauthorized",
        details: [],
        error: "You do not have permission to perform this action.",
      };
    }
  }
  const parsed = HANDLERS[tool].schema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      ok: false,
      title: "Action unavailable",
      details: [],
      error: "The action details are invalid.",
    };
  }
  const refusal = await writeTargetRefusal(tool, parsed.data as Record<string, unknown>, {
    workspaceId: context.organization.id,
    userId: context.user.id,
    roleKey: context.roleKey,
  });
  if (refusal) {
    return {
      ok: false,
      title: "Action unavailable",
      details: [],
      error: refusal,
    };
  }
  try {
    return await resolveAgentWritePreview(
      tool,
      parsed.data as Record<string, unknown>,
      context.organization.id,
      context.user.id,
    );
  } catch {
    return {
      ok: false,
      title: "Action unavailable",
      details: [],
      error: "The action details could not be verified.",
    };
  }
}

function auditResource(input: Record<string, unknown>) {
  const candidates = [
    ["application", input.applicationId],
    ["candidate", input.candidateId],
    ["job", input.jobId],
    ["task", input.taskId],
    ["offer", input.offerId],
  ] as const;
  for (const [resourceType, value] of candidates) {
    if (typeof value === "string" && value) {
      return { resourceType, resourceId: value };
    }
  }
  return {};
}

async function logConfirmedAgentWrite(input: {
  workspaceId: string;
  actorId: string;
  actorEmail?: string;
  toolName: string;
  actionId?: string;
  receiptId?: string;
  result: WriteResult;
  replayed?: boolean;
  normalizedInput: Record<string, unknown>;
}) {
  await logAuditEvent({
    workspaceId: input.workspaceId,
    actorId: input.actorId,
    actorEmail: input.actorEmail,
    action: input.replayed
      ? "ai.write_action.replayed"
      : "ai.write_action.confirmed",
    ...auditResource(input.normalizedInput),
    metadata: {
      toolName: input.toolName,
      actionId: input.actionId ?? null,
      receiptId: input.receiptId ?? null,
      success: input.result.success,
      // Deliberately omit email bodies, notes, prompts, and generated prose.
      source: "harly_ai",
    },
    severity: input.result.success ? "info" : "warning",
  });
}

const moveStageSchema = z.object({
  applicationId: z.string().min(1),
  toStageId: z.string().min(1),
});

const rejectSchema = z.object({
  applicationId: z.string().min(1),
  reasonCode: z
    .string()
    .trim()
    .max(64)
    .nullish()
    .transform((value) => value || undefined),
  note: z
    .string()
    .trim()
    .max(2000)
    .nullish()
    .transform((value) => value || undefined),
  /** Explicit: the model must say whether the candidate is emailed. */
  sendEmail: z.boolean(),
});

const createTaskSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z
    .string()
    .trim()
    .max(2000)
    .nullable()
    .optional()
    .transform((value) => value ?? undefined),
  priority: z.enum(["low", "medium", "high", "urgent"]).default("medium"),
  dueDate: z
    .string()
    .nullable()
    .optional()
    .transform((value) => value ?? undefined),
  candidateId: z.uuid().optional().nullable(),
  applicationId: z.uuid().optional().nullable(),
  jobId: z.uuid().optional().nullable(),
});

const updateTaskSchema = z.object({
  // The strict AI tool sends every update field, using null for fields the user
  // did not ask to change. Convert those nulls to undefined before forwarding
  // the update to the task action, where undefined means "leave unchanged".
  taskId: z
    .string()
    .min(1)
    .nullable()
    .optional()
    .transform((value) => value ?? undefined),
  // Older model turns used taskIds for a best-effort loop. Reject that shape so
  // no confirmation can silently turn into a partial batch operation.
  taskIds: z.undefined().optional(),
  status: z
    .enum(["pending", "in_progress", "completed", "canceled"])
    .nullable()
    .optional()
    .transform((value) => value ?? undefined),
  title: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .nullable()
    .optional()
    .transform((value) => value ?? undefined),
  priority: z
    .enum(["low", "medium", "high", "urgent"])
    .nullable()
    .optional()
    .transform((value) => value ?? undefined),
  dueDate: z
    .string()
    .nullable()
    .optional()
    .transform((value) => value ?? undefined),
  clearDueDate: z.boolean().optional().default(false),
  ownerId: z
    .string()
    .min(1)
    .nullable()
    .optional()
    .transform((value) => value ?? undefined),
});

const completeMyOpenTasksSchema = z.object({});

const createJobSchema = z.object({
  title: z.string().trim().min(3).max(200),
  jobSummary: z.string().trim().min(10).max(2000),
  sections: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(120),
        bullets: z.array(z.string().trim().min(1).max(500)).min(1).max(8),
      }),
    )
    .min(2)
    .max(6),
  department: z.string().trim().max(120).nullable(),
  location: z.string().trim().max(200).nullable(),
  employmentType: z.enum(["full_time", "part_time", "contract", "internship"]),
  workplaceType: z.enum(["remote", "hybrid", "onsite"]),
  experienceLevel: z.string().trim().max(120).nullable(),
  keywords: z.array(z.string().trim().min(1).max(80)).max(20),
});

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function jobDraftToHtml(input: z.infer<typeof createJobSchema>): string {
  const sections = input.sections.map(
    (section) =>
      `<h2>${escapeHtml(section.title)}</h2><ul>${section.bullets
        .map((bullet) => `<li>${escapeHtml(bullet)}</li>`)
        .join("")}</ul>`,
  );
  return `<p>${escapeHtml(input.jobSummary)}</p>${sections.join("")}`;
}

const addNoteSchema = z.object({
  candidateId: z.string().min(1),
  body: z.string().trim().min(1).max(2000),
});

const addTagSchema = z.object({
  candidateId: z.string().min(1),
  label: z.string().trim().min(1).max(50),
});

const createOfferSchema = z.object({
  applicationId: z.string().min(1),
  title: z.string().trim().min(1).max(200),
  salaryAmount: z.number().nullable(),
  currency: z.string().max(8).nullable(),
  salaryPeriod: z.enum(["annual", "monthly"]).nullable(),
  equity: z.string().max(100).nullable(),
  startDate: z.string().nullable(),
  expiresAt: z.string().nullable(),
  notes: z.string().max(2000).nullable(),
});

const offerIdSchema = z.object({ offerId: z.string().min(1) });

const decideOfferSchema = z.object({
  offerId: z.string().min(1),
  decision: z.enum(["accepted", "declined"]),
});

const scheduleInterviewSchema = z.object({
  candidateId: z.string().min(1),
  applicationId: z.string().min(1),
  type: z.enum(["screening", "culture_fit", "technical", "onsite", "final"]),
  mode: z.enum(["video", "phone", "onsite"]),
  scheduledAt: z.string().min(1),
  timeZone: z.string().trim().max(80).nullable().optional(),
  durationMins: z.number().int().min(5).max(480).default(45),
  interviewerId: z.string().nullable(),
  title: z.string().trim().max(120).nullable().optional(),
  location: z.string().trim().max(500).nullable().optional(),
  /** Internal notes for the hiring team. Never sent to the candidate. */
  notes: z.string().trim().max(5000).nullable().optional(),
  /** What the candidate reads in the invitation. */
  candidateMessage: z.string().trim().max(2000).nullable().optional(),
  panelIds: z.array(z.string().trim().min(1)).max(20).optional(),
  meetingProvider: z
    .enum(["auto", "google_meet", "zoom", "teams", "jitsi", "external"])
    .default("auto"),
  sendEmail: z.boolean().default(true),
});

/** Models can carry the sentence's final full stop into a structured title. */
function normalizeInterviewTitle(title: string | null | undefined) {
  if (!title) return title;
  const trimmed = title.trim();
  if (
    trimmed.endsWith(".") &&
    !trimmed.slice(0, -1).includes(".") &&
    /[A-Za-zÀ-ÿ)]$/.test(trimmed.slice(0, -1))
  ) {
    return trimmed.slice(0, -1).trimEnd();
  }
  return trimmed;
}

const addToPoolSchema = z.object({
  candidateId: z.string().min(1),
  source: z
    .enum(["applied", "imported", "sourced", "referred"])
    .nullable()
    .optional()
    .transform((value) => value ?? undefined),
  reason: z
    .string()
    .max(500)
    .nullable()
    .optional()
    .transform((value) => value ?? undefined),
});

const assignFromPoolSchema = z.object({
  candidateId: z.string().min(1),
  jobId: z.string().min(1),
});

const scorecardSchema = z.object({
  candidateId: z.string().min(1),
  applicationId: z.string().uuid(),
  stageId: z.string().uuid().nullable().optional(),
  rating: z.enum(["strong", "mixed", "weak"]),
  comment: z
    .string()
    .max(2000)
    .nullable()
    .optional()
    .transform((value) => value ?? undefined),
});

const sendEmailSchema = z.object({
  candidateId: z.string().min(1),
  toEmail: z.email(),
  subject: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(10000),
});

const undoAgentActionSchema = z.object({
  receiptId: z.string().trim().min(1),
});

const generateCandidateScoreSchema = z.object({
  applicationId: z.string().min(1),
  candidateName: z.string().trim().min(1).max(240),
  jobTitle: z.string().trim().min(1).max(240),
});

const bulkScoreJobSchema = z.object({
  jobId: z.string().min(1),
  jobTitle: z.string().trim().min(1).max(240),
});

const applyAutomationProposalSchema = z.object({
  proposalId: z.string().uuid(),
  previewToken: z.string().min(20).optional(),
});

const retryAutomationRunSchema = z.object({
  runId: z.string().uuid(),
});

const reconcileAutomationRunSchema = z.object({
  runId: z.string().uuid(),
  nodeId: z.string().trim().min(1).max(80),
  decision: z.enum(["succeeded", "failed"]),
  note: z.string().trim().min(3).max(1000),
  // Nullish (not optional): the model sends explicit nulls under strict
  // function schemas, while dashboard clients omit the keys.
  providerRef: z.string().trim().max(300).nullish(),
  outputJson: z.string().max(64000).nullish(),
});

const replayAutomationRunSchema = z.object({
  runId: z.string().uuid(),
  stepIndex: z.number().int().min(0),
});

/**
 * Handlers receive the validated input + the resolved workspace/user context.
 * Each returns a normalized WriteResult.
 */
const HANDLERS = {
  undoAgentAction: {
    schema: undoAgentActionSchema,
    run: async (
      input: z.infer<typeof undoAgentActionSchema>,
    ): Promise<WriteResult> => undoAgentWriteAction(input.receiptId),
  },

  moveCandidateStage: {
    schema: moveStageSchema,
    run: async (
      input: z.infer<typeof moveStageSchema>,
      ctx: { workspaceId: string },
    ): Promise<WriteResult> => {
      const before = await getApplicationForApi({
        applicationId: input.applicationId,
        workspaceId: ctx.workspaceId,
      });
      if (!before) {
        return { success: false, error: "Application not found." };
      }
      const res = await moveApplicationStage({
        applicationId: input.applicationId,
        fromStageId: null,
        toStageId: input.toStageId,
        workspaceId: ctx.workspaceId,
        // A move the assistant makes is quiet, like a manual one.
        notifyCandidate: false,
        surface: "ai_chat",
      });
      return {
        success: res.success,
        error: res.error,
        message: "Stage updated.",
        targets: recordTargets({ applicationId: input.applicationId }),
        ...(res.success && before.currentStageId
          ? {
              undo: {
                kind: "moveCandidateStage" as const,
                applicationId: input.applicationId,
                expectedCurrentStageId: input.toStageId,
                previousStageId: before.currentStageId,
              },
            }
          : {}),
      };
    },
  },

  rejectCandidate: {
    schema: rejectSchema,
    run: async (
      input: z.infer<typeof rejectSchema>,
      ctx: { workspaceId: string },
    ): Promise<WriteResult> => {
      const res = await updateApplicationStatus({
        applicationIds: [input.applicationId],
        workspaceId: ctx.workspaceId,
        status: "rejected",
        surface: "ai_chat",
        rejection: {
          reasonCode: input.reasonCode ?? LEGACY_REJECTION_REASON_CODE,
          note: input.note,
          sendEmail: input.sendEmail,
        },
      });
      return {
        success: res.success,
        error: res.error,
        message: "Candidate rejected.",
        targets: recordTargets({ applicationId: input.applicationId }),
      };
    },
  },

  createTask: {
    schema: createTaskSchema,
    run: async (
      input: z.infer<typeof createTaskSchema>,
      ctx: { workspaceId: string; userId: string },
    ): Promise<WriteResult> => {
      const res = await createTask({
        title: input.title,
        description: input.description,
        priority: input.priority,
        status: "pending",
        dueDate: input.dueDate,
        // Default the owner to the current user when the agent doesn't specify one.
        ownerId: ctx.userId,
        candidateId: input.candidateId,
        applicationId: input.applicationId,
        jobId: input.jobId,
      });
      return {
        success: res.success,
        error: res.error,
        message: "Task created.",
        targets: recordTargets({
          taskId: res.success ? res.taskId : undefined,
          candidateId: input.candidateId,
          applicationId: input.applicationId,
          jobId: input.jobId,
        }),
        ...(res.success && res.taskId ? { taskId: res.taskId } : {}),
        ...(res.success && res.taskId && res.updatedAt
          ? {
              undo: {
                kind: "deleteTask" as const,
                taskId: res.taskId,
                expectedUpdatedAt: res.updatedAt,
              },
            }
          : {}),
      };
    },
  },

  updateTask: {
    schema: updateTaskSchema,
    run: async (
      input: z.infer<typeof updateTaskSchema>,
      ctx: { workspaceId: string; userId: string },
    ): Promise<WriteResult> => {
      void ctx;
      if (!input.taskId) {
        return { success: false, error: "No task specified." };
      }
      const hasField =
        input.status !== undefined ||
        input.title !== undefined ||
        input.priority !== undefined ||
        input.dueDate !== undefined ||
        input.ownerId !== undefined ||
        input.clearDueDate;
      if (!hasField) {
        return { success: false, error: "Nothing to change." };
      }

      const res = await updateTask({
        taskId: input.taskId,
        status: input.status,
        title: input.title,
        priority: input.priority,
        dueDate: input.clearDueDate ? "" : input.dueDate,
        ownerId: input.ownerId,
      });
      return {
        success: res.success,
        error: res.error,
        message: "Task updated.",
        targets: recordTargets({ taskId: input.taskId }),
      };
    },
  },

  completeMyOpenTasks: {
    schema: completeMyOpenTasksSchema,
    run: async (): Promise<WriteResult> => {
      const res = await completeMyOpenTasks();
      if (!res.success) {
        return { success: false, error: res.error };
      }
      return {
        success: true,
        updatedCount: res.updatedCount ?? 0,
        message:
          res.updatedCount === 1
            ? "Completed 1 open task assigned to you."
            : `Completed ${res.updatedCount ?? 0} open tasks assigned to you.`,
      };
    },
  },

  createJob: {
    schema: createJobSchema,
    run: async (
      input: z.infer<typeof createJobSchema>,
      ctx: { workspaceId: string; userId: string },
    ): Promise<WriteResult> => {
      const permission = await requirePermission("jobs:create");
      if (permission.organization.id !== ctx.workspaceId) {
        return {
          success: false,
          error: "Workspace changed. Please try again.",
        };
      }

      const job = await createJobForApi({
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.userId,
        values: {
          title: input.title,
          description: jobDraftToHtml(input),
          department: input.department,
          location: input.location,
          employmentType: input.employmentType,
          workplaceType: input.workplaceType,
          experienceLevel: input.experienceLevel,
          keywords: input.keywords,
          status: "draft",
        },
      });

      await logAuditEvent({
        workspaceId: ctx.workspaceId,
        actorId: ctx.userId,
        actorEmail: permission.user.email,
        action: "job.created",
        resourceType: "job",
        resourceId: job.id,
        severity: "info",
        metadata: { title: job.title, slug: job.slug, source: "harly_ai" },
      });
      revalidatePath("/dashboard/jobs");
      return {
        success: true,
        message: `Draft job created: ${job.title}.`,
        targets: recordTargets({ jobId: job.id }),
      };
    },
  },

  addCandidateNote: {
    schema: addNoteSchema,
    run: async (
      input: z.infer<typeof addNoteSchema>,
      ctx: { workspaceId: string },
    ): Promise<WriteResult> => {
      const res = await createCandidateNote({
        candidateId: input.candidateId,
        workspaceId: ctx.workspaceId,
        body: input.body,
      });
      return {
        success: res.success,
        error: res.error,
        message: "Note added.",
        targets: recordTargets({ candidateId: input.candidateId }),
      };
    },
  },

  addCandidateTag: {
    schema: addTagSchema,
    run: async (
      input: z.infer<typeof addTagSchema>,
      ctx: { workspaceId: string },
    ): Promise<WriteResult> => {
      const res = await addCandidateTag({
        candidateId: input.candidateId,
        workspaceId: ctx.workspaceId,
        label: input.label,
      });
      return {
        success: res.success,
        error: res.error,
        message: "Tag added.",
        targets: recordTargets({ candidateId: input.candidateId }),
      };
    },
  },

  createOffer: {
    schema: createOfferSchema,
    run: async (
      input: z.infer<typeof createOfferSchema>,
    ): Promise<WriteResult> => {
      const res = await createOffer({
        applicationId: input.applicationId,
        title: input.title,
        salaryAmount: input.salaryAmount,
        currency: input.currency,
        salaryPeriod: input.salaryPeriod,
        equity: input.equity,
        startDate: input.startDate,
        expiresAt: input.expiresAt,
        notes: input.notes,
      });
      return {
        success: res.success,
        error: res.error,
        message: "Offer drafted.",
        targets: recordTargets({ applicationId: input.applicationId }),
      };
    },
  },

  sendOffer: {
    schema: offerIdSchema,
    run: async (input: z.infer<typeof offerIdSchema>): Promise<WriteResult> => {
      const res = await sendOffer({ offerId: input.offerId });
      return {
        success: res.success,
        error: res.error,
        message: "Offer sent.",
        targets: recordTargets({ offerId: input.offerId }),
      };
    },
  },

  decideOffer: {
    schema: decideOfferSchema,
    run: async (
      input: z.infer<typeof decideOfferSchema>,
    ): Promise<WriteResult> => {
      const res = await decideOffer({
        offerId: input.offerId,
        decision: input.decision,
      });
      return {
        success: res.success,
        error: res.error,
        message: `Offer marked ${input.decision}.`,
        targets: recordTargets({ offerId: input.offerId }),
      };
    },
  },

  scheduleInterview: {
    schema: scheduleInterviewSchema,
    run: async (
      input: z.infer<typeof scheduleInterviewSchema>,
      ctx: { workspaceId: string },
    ): Promise<WriteResult> => {
      const res = await scheduleInterview({
        workspaceId: ctx.workspaceId,
        candidateId: input.candidateId,
        applicationId: input.applicationId,
        type: input.type,
        mode: input.mode,
        scheduledAt: input.scheduledAt,
        timeZone: input.timeZone,
        durationMins: input.durationMins,
        interviewerId: input.interviewerId ?? "",
        title: normalizeInterviewTitle(input.title),
        location: input.location,
        notes: input.notes,
        candidateMessage: input.candidateMessage,
        panelIds: input.panelIds,
        meetingProvider: input.meetingProvider,
        sendEmail: input.sendEmail,
      });
      const outcome =
        res.success && res.interviewId
          ? await verifyInterviewOutcome({
              workspaceId: ctx.workspaceId,
              interviewId: res.interviewId,
              candidateId: input.candidateId,
            })
          : null;
      const outcomeStatus = !outcome
        ? "unverified"
        : res.emailStatus === "failed"
          ? "needs_attention"
          : outcome.outcomeStatus;
      const message = !res.success
        ? "Interview could not be scheduled."
        : outcomeStatus === "complete"
          ? "Interview scheduled and verified."
          : outcomeStatus === "missing_meeting_link"
            ? "Interview saved, but no meeting link was created."
            : outcomeStatus === "unverified"
              ? "Interview was submitted, but its saved state could not be verified."
              : "Interview saved, but delivery needs attention.";
      return {
        success: res.success,
        error: res.error,
        message: res.warning ? `${message} ${res.warning}` : message,
        targets: recordTargets({
          interviewId: res.success ? res.interviewId : undefined,
          candidateId: input.candidateId,
          applicationId: input.applicationId,
        }),
        ...(res.success
          ? {
              interviewId: res.interviewId,
              persisted: Boolean(outcome?.persisted),
              deliveryStatus: outcomeStatus,
              emailStatus: res.emailStatus ?? "skipped",
              meetingLink: outcome?.meetingLink ?? null,
              syncs: outcome?.syncs ?? [],
            }
          : {}),
        ...(res.success && res.interviewId
          ? {
              undo: {
                kind: "cancelInterview" as const,
                interviewId: res.interviewId,
                candidateId: input.candidateId,
                expectedStatus: "scheduled" as const,
              },
            }
          : {}),
      };
    },
  },

  addToTalentPool: {
    schema: addToPoolSchema,
    run: async (
      input: z.infer<typeof addToPoolSchema>,
    ): Promise<WriteResult> => {
      const res = await addToPoolAction({
        candidateId: input.candidateId,
        source: input.source,
        reason: input.reason,
      });
      return {
        success: res.success,
        error: res.success ? undefined : res.error,
        message: "Added to talent pool.",
        targets: recordTargets({ candidateId: input.candidateId }),
      };
    },
  },

  assignFromPoolToJob: {
    schema: assignFromPoolSchema,
    run: async (
      input: z.infer<typeof assignFromPoolSchema>,
    ): Promise<WriteResult> => {
      const res = await assignFromPoolToJobAction({
        candidateId: input.candidateId,
        jobId: input.jobId,
      });
      return {
        success: res.success,
        error: res.success ? undefined : res.error,
        message: "Assigned to job.",
        targets: recordTargets({ candidateId: input.candidateId, jobId: input.jobId }),
      };
    },
  },

  createScorecard: {
    schema: scorecardSchema,
    run: async (
      input: z.infer<typeof scorecardSchema>,
      ctx: { workspaceId: string },
    ): Promise<WriteResult> => {
      const res = await createScorecard({
        candidateId: input.candidateId,
        workspaceId: ctx.workspaceId,
        applicationId: input.applicationId,
        stageId: input.stageId,
        rating: input.rating,
        comment: input.comment,
      });
      return {
        success: res.success,
        error: res.error,
        message: "Scorecard added.",
        targets: recordTargets({ candidateId: input.candidateId, applicationId: input.applicationId }),
      };
    },
  },

  sendCandidateEmail: {
    schema: sendEmailSchema,
    run: async (
      input: z.infer<typeof sendEmailSchema>,
      ctx: { workspaceId: string },
    ): Promise<WriteResult> => {
      const [candidate] = await db
        .select({ email: candidates.email })
        .from(candidates)
        .where(
          and(
            eq(candidates.id, input.candidateId),
            eq(candidates.workspaceId, ctx.workspaceId),
            isNull(candidates.deletedAt),
          ),
        )
        .limit(1);
      if (!candidate) return { success: false, error: "Candidate not found." };
      if (
        candidate.email.trim().toLowerCase() !==
        input.toEmail.trim().toLowerCase()
      ) {
        return {
          success: false,
          error:
            "The candidate email changed. Review the action again before sending.",
        };
      }
      const res = await sendCandidateMessage({
        candidateId: input.candidateId,
        workspaceId: ctx.workspaceId,
        toEmail: candidate.email,
        subject: input.subject,
        body: input.body,
      });
      return {
        success: res.success,
        error: res.error,
        message: "Email sent.",
        targets: recordTargets({ candidateId: input.candidateId }),
      };
    },
  },

  generateCandidateScore: {
    schema: generateCandidateScoreSchema,
    run: async (
      input: z.infer<typeof generateCandidateScoreSchema>,
    ): Promise<WriteResult> => {
      const generated = await generateAiEvaluationAction({
        applicationId: input.applicationId,
      });
      if (!generated.success) {
        return {
          success: false,
          error:
            generated.reason === "not_configured"
              ? "AI scoring is not configured for this workspace."
              : generated.error,
        };
      }

      const context = await requirePermission("collab:write");
      const viewer = await resolveSearchActor();
      if ((await hiddenScoreApplicationIds(viewer, [input.applicationId])).has(input.applicationId)) {
        return {
          success: true,
          message: `AI evaluation generated for ${input.candidateName}. ${HIDDEN_EVALUATION_NOTE}`,
          targets: recordTargets({ applicationId: input.applicationId }),
        };
      }
      const facts = (await loadScoreFacts(context.organization.id, [input.applicationId])).get(
        input.applicationId,
      );
      const stored = await db
        .select({
          rubricId: aiEvaluations.rubricId,
          score: aiEvaluations.score,
          evidenceCoverage: aiEvaluations.evidenceCoverage,
          recommendation: aiEvaluations.recommendation,
          summary: aiEvaluations.summary,
          strengths: aiEvaluations.strengths,
          gaps: aiEvaluations.gaps,
          usedResume: aiEvaluations.usedResume,
        })
        .from(aiEvaluations)
        .where(
          and(
            eq(aiEvaluations.workspaceId, context.organization.id),
            eq(aiEvaluations.applicationId, input.applicationId),
          ),
        )
        .orderBy(desc(aiEvaluations.updatedAt))
        .limit(1);
      const [evaluation] = await shareableEvaluationText(stored, {
        permissions: await getCurrentPermissions(),
      });

      if (!evaluation) {
        return { success: false, error: "Evaluation was not saved." };
      }

      return {
        success: true,
        message: `AI evaluation generated for ${input.candidateName}.`,
        targets: recordTargets({ applicationId: input.applicationId }),
        evaluation: {
          candidateName: input.candidateName,
          jobTitle: input.jobTitle,
          score: evaluation.score,
          ...coverageFields(facts),
          recommendation: evaluation.recommendation,
          summary: evaluation.summary,
          strengths: evaluation.strengths,
          gaps: evaluation.gaps,
          usedResume: evaluation.usedResume,
        },
      };
    },
  },

  bulkScoreJob: {
    schema: bulkScoreJobSchema,
    run: async (
      input: z.infer<typeof bulkScoreJobSchema>,
    ): Promise<WriteResult> => {
      const result = await bulkGenerateAiEvaluationsForJobAction({
        jobId: input.jobId,
      });
      if (!result.success) {
        return {
          success: false,
          error: result.error ?? "Bulk scoring failed.",
        };
      }
      return {
        success: true,
        message: result.queued
          ? `Started rating ${result.queued} applicants for ${input.jobTitle}. They are scored in the background; the job page shows the progress.`
          : `Every active applicant for ${input.jobTitle} already has a current score.`,
        targets: recordTargets({ jobId: input.jobId }),
        queued: result.queued,
      };
    },
  },

  applyAutomationProposal: {
    schema: applyAutomationProposalSchema,
    run: async (
      input: z.infer<typeof applyAutomationProposalSchema>,
      ctx: { workspaceId: string; userId: string; actionId?: string },
    ): Promise<WriteResult> => {
      // The confirmation receipt's action id is supplied by the outer
      // confirmation boundary. A proposal gets a second CAS/idempotency guard
      // below when the handler is called without a receipt in tests.
      const proposal = await getAutomationProposal({
        workspaceId: ctx.workspaceId,
        actorId: ctx.userId,
        proposalId: input.proposalId,
      });
      if (
        !proposal.simulation ||
        !verifyAutomationProposalPreviewToken({
          token: input.previewToken,
          proposalId: proposal.id,
          graphHash: proposal.simulation.graphHash,
        })
      ) {
        return {
          success: false,
          error:
            "A fresh server preview is required before applying this automation proposal.",
        };
      }
      const result = await applyAutomationProposal({
        workspaceId: ctx.workspaceId,
        actorId: ctx.userId,
        proposalId: input.proposalId,
        actionId: ctx.actionId ?? `agent:${input.proposalId}`,
        previewToken: input.previewToken,
      });
      return {
        success: true,
        message: "Automation proposal applied to a draft. It has not been published.",
        workflowId: result.workflowId,
        draftRevision: result.draftRevision,
        replayed: result.replayed,
      };
    },
  },

  retryAutomationRun: {
    schema: retryAutomationRunSchema,
    run: async (
      input: z.infer<typeof retryAutomationRunSchema>,
    ): Promise<WriteResult> => {
      const run = await retryRun(await resolveSearchActor(), { runId: input.runId });
      return {
        success: true,
        message: "The failed automation run was queued for a retryable step.",
        runId: run.id,
      };
    },
  },

  reconcileAutomationRun: {
    schema: reconcileAutomationRunSchema,
    run: async (
      input: z.infer<typeof reconcileAutomationRunSchema>,
      ctx: { workspaceId: string },
    ): Promise<WriteResult> => {
      let output: z.infer<typeof jsonValueSchema> | undefined;
      if (input.outputJson?.trim()) {
        try {
          const parsed = jsonValueSchema.safeParse(JSON.parse(input.outputJson));
          if (!parsed.success) {
            return { success: false, error: "The reconciliation output must be valid JSON." };
          }
          output = parsed.data;
        } catch {
          return { success: false, error: "The reconciliation output is not valid JSON." };
        }
      }
      const result = await resolveWorkflowUncertain({
        workspaceId: ctx.workspaceId,
        runId: input.runId,
        nodeId: input.nodeId,
        decision: input.decision,
        note: input.note,
        providerRef: input.providerRef ?? undefined,
        ...(output === undefined ? {} : { output }),
      });
      if (!result.ok) return { success: false, error: result.error };
      return {
        success: true,
        message: `The uncertain automation action was reconciled as ${input.decision}.`,
        runId: input.runId,
        resumedStatus: result.resumedStatus,
      };
    },
  },

  replayAutomationRun: {
    schema: replayAutomationRunSchema,
    run: async (
      input: z.infer<typeof replayAutomationRunSchema>,
    ): Promise<WriteResult> => {
      const run = await replayRunFromStep({
        actor: await resolveSearchActor(),
        id: input.runId,
        stepIndex: input.stepIndex,
      });
      return {
        success: true,
        message: "The automation run replay was queued from the selected step.",
        runId: run.id,
        replayOfRunId: input.runId,
        stepIndex: input.stepIndex,
      };
    },
  },
} as const;

// Compile-time guard: HANDLERS keys must exactly match the client-safe registry
// in write-tool-names.ts. If they drift, this assignment fails to type-check.
const _handlerKeysMatchRegistry: Record<AgentWriteTool, unknown> = HANDLERS;
void _handlerKeysMatchRegistry;

/**
 * Invoked from the chat panel when the user CONFIRMS a write the agent proposed.
 * Resolves the workspace from the session, validates the input against the
 * tool's schema, and runs the underlying server action.
 */
export async function confirmAgentWriteAction(
  tool: string,
  rawInput: unknown,
  actionId?: string,
): Promise<WriteResult> {
  if (!isAgentWriteTool(tool)) {
    return { success: false, error: "Unknown action." };
  }
  // Public demo: the chat route never offers these tools, but a crafted
  // confirm call must not reach them either.
  if (isDemoBlockedAgentTool(tool)) {
    return { success: false, error: "This action is disabled in the demo." };
  }

  const context = await getWorkspaceContextOrNull();
  if (!context) {
    return { success: false, error: "Not signed in." };
  }

  const requiredPermission = AGENT_WRITE_TOOL_PERMISSIONS[tool];
  if (requiredPermission) {
    const permissions = await getActorPermissions(
      context.organization.id,
      context.user.id,
    );
    if (!permissions.includes(requiredPermission)) {
      return {
        success: false,
        error: "You do not have permission to perform this action.",
      };
    }
  }

  const handler = HANDLERS[tool];
  const parsed = handler.schema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? "Invalid input.",
    };
  }

  const refusal = await writeTargetRefusal(tool, parsed.data as Record<string, unknown>, {
    workspaceId: context.organization.id,
    userId: context.user.id,
    roleKey: context.roleKey,
  });
  if (refusal) {
    return { success: false, error: refusal };
  }
  if (await toolRepeatsPrivateText(context.organization.id, tool, parsed.data)) {
    return { success: false, error: PRIVATE_TEXT_REFUSAL };
  }

  const receipt = actionId
    ? await reserveAgentAction({
        workspaceId: context.organization.id,
        actorId: context.user.id,
        actionId,
        toolName: tool,
        normalizedInput: parsed.data,
      })
    : null;

  if (receipt?.kind === "replay") {
    const result = {
      ...receipt.result,
      replayed: true,
      receiptId: receipt.receiptId,
    };
    await logConfirmedAgentWrite({
      workspaceId: context.organization.id,
      actorId: context.user.id,
      actorEmail:
        "email" in context.user && typeof context.user.email === "string"
          ? context.user.email
          : undefined,
      toolName: tool,
      actionId,
      receiptId: receipt.receiptId,
      result,
      replayed: true,
      normalizedInput: parsed.data,
    });
    return result;
  }
  if (receipt?.kind === "conflict") {
    return { success: false, error: receipt.error };
  }

  try {
    // The handler union is keyed by `tool`; the validated input matches its
    // schema. TS can't correlate the two across the union, so cast at the call.
    const run = handler.run as (
      input: unknown,
      ctx: { workspaceId: string; userId: string; actionId?: string },
    ) => Promise<WriteResult>;
    const result = await run(parsed.data, {
      workspaceId: context.organization.id,
      userId: context.user.id,
      actionId,
    });
    if (receipt?.kind === "reserved") {
      await receipt.complete(result);
      const completed = { ...result, receiptId: receipt.receiptId };
      await logConfirmedAgentWrite({
        workspaceId: context.organization.id,
        actorId: context.user.id,
        actorEmail:
          "email" in context.user && typeof context.user.email === "string"
            ? context.user.email
            : undefined,
        toolName: tool,
        actionId,
        receiptId: receipt.receiptId,
        result: completed,
        normalizedInput: parsed.data,
      });
      return completed;
    }
    await logConfirmedAgentWrite({
      workspaceId: context.organization.id,
      actorId: context.user.id,
      actorEmail:
        "email" in context.user && typeof context.user.email === "string"
          ? context.user.email
          : undefined,
      toolName: tool,
      actionId,
      result,
      normalizedInput: parsed.data,
    });
    return result;
  } catch (error) {
    log.error({ error, tool }, "agent write failed");
    const result = {
      success: false,
      error: "The action failed. Please try again.",
    } satisfies WriteResult;
    if (receipt?.kind === "reserved") {
      await receipt.complete(result);
    }
    await logConfirmedAgentWrite({
      workspaceId: context.organization.id,
      actorId: context.user.id,
      actorEmail:
        "email" in context.user && typeof context.user.email === "string"
          ? context.user.email
          : undefined,
      toolName: tool,
      actionId,
      receiptId: receipt?.kind === "reserved" ? receipt.receiptId : undefined,
      result,
      normalizedInput: parsed.data,
    });
    return result;
  }
}

/** Undo a previously completed, reversible Harly write from its receipt. */
export async function undoAgentWriteAction(
  receiptId: string,
): Promise<WriteResult> {
  const context = await getWorkspaceContextOrNull();
  if (!context) return { success: false, error: "Not signed in." };

  const receipt = await getAgentActionReceipt({
    workspaceId: context.organization.id,
    actorId: context.user.id,
    receiptId,
  });
  const undo = parseAgentActionUndo(receipt?.result?.undo);
  if (!receipt || !undo) {
    return { success: false, error: "This action cannot be undone." };
  }

  if (
    undo.kind === "deleteTask" &&
    !(await taskInCallerScope(
      {
        workspaceId: context.organization.id,
        userId: context.user.id,
        roleKey: context.roleKey,
      },
      undo.taskId,
    ))
  ) {
    return { success: false, error: "This action cannot be undone." };
  }

  const undoActionId = `undo:${receiptId}`;
  const reservation = await reserveAgentAction({
    workspaceId: context.organization.id,
    actorId: context.user.id,
    actionId: undoActionId,
    toolName: "undoAgentAction",
    normalizedInput: undo,
  });
  if (reservation.kind === "replay") {
    return {
      ...reservation.result,
      replayed: true,
      receiptId: reservation.receiptId,
    };
  }
  if (reservation.kind === "conflict") {
    return { success: false, error: reservation.error };
  }

  try {
    const result =
      undo.kind === "moveCandidateStage"
        ? await moveApplicationStage({
            applicationId: undo.applicationId,
            fromStageId: undo.expectedCurrentStageId,
            toStageId: undo.previousStageId,
            workspaceId: context.organization.id,
            notifyCandidate: false,
            surface: "ai_chat",
          })
        : undo.kind === "deleteTask"
          ? await deleteTask(undo.taskId, undo.expectedUpdatedAt)
          : await setInterviewStatus({
              interviewId: undo.interviewId,
              candidateId: undo.candidateId,
              status: "canceled",
            });
    const normalized: WriteResult = {
      success: result.success,
      error: result.error,
      message: result.success ? "Action undone." : result.error,
      targets:
        undo.kind === "moveCandidateStage"
          ? recordTargets({ applicationId: undo.applicationId })
          : undo.kind === "deleteTask"
            ? recordTargets({ taskId: undo.taskId })
            : recordTargets({ interviewId: undo.interviewId, candidateId: undo.candidateId }),
    };
    await reservation.complete(normalized);
    await logAuditEvent({
      workspaceId: context.organization.id,
      actorId: context.user.id,
      action: "ai.write_action.undone",
      resourceType:
        undo.kind === "moveCandidateStage"
          ? "application"
          : undo.kind === "deleteTask"
            ? "task"
            : "interview",
      resourceId:
        undo.kind === "moveCandidateStage"
          ? undo.applicationId
          : undo.kind === "deleteTask"
            ? undo.taskId
            : undo.interviewId,
      metadata: {
        source: "harly_ai",
        receiptId,
        undoReceiptId: reservation.receiptId,
        toolName: receipt.toolName,
        success: normalized.success,
      },
      severity: normalized.success ? "info" : "warning",
    });
    return { ...normalized, receiptId: reservation.receiptId };
  } catch (error) {
    log.error({ error }, "agent undo failed");
    const result = {
      success: false,
      error: "The undo action failed. Please try again.",
    } satisfies WriteResult;
    await reservation.complete(result);
    return result;
  }
}
