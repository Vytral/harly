import "server-only";

import { tool } from "ai";
import { z } from "zod";

import type { Permission } from "@/features/workspaces/permissions";
import { isToolAllowed } from "./tool-permissions";

/**
 * WRITE tool definitions for Harly AI.
 *
 * These intentionally have NO `execute`: the model emits the call, the panel
 * renders a confirm/cancel card, and on confirm the client routes the input
 * through `confirmAgentWriteAction` (write-actions.ts). Keep the keys in sync
 * with the HANDLERS map there.
 *
 * Every input includes a `summary` string the model must fill , a one-line,
 * human-readable description of the action for the confirmation card. This lets
 * the panel render any write tool generically without per-tool UI.
 */

const summary = z
  .string()
  .describe(
    "A short, human-readable one-line summary of this action for the confirmation card, e.g. 'Move Ana Soto to Interview'.",
  );

export function buildWriteTools(permissions?: readonly Permission[]) {
  const tools = {
    undoAgentAction: tool({
      strict: true,
      description:
        "Propose undoing one recent reversible Harly action. WRITE action — requires user confirmation. Use only the receiptId returned by recentAgentActions after the user says undo, deshazlo, or deshaz lo último; never invent or expose receipt ids.",
      inputSchema: z.object({
        summary,
        receiptId: z
          .string()
          .min(1)
          .describe("The recent reversible action receipt selected by Harly."),
      }),
    }),

    moveCandidateStage: tool({
      strict: true,
      description:
        "Propose moving a candidate's application to a different pipeline stage. WRITE action , requires user confirmation; never assume success. Read the destination stage id from jobDetail first.",
      inputSchema: z.object({
        summary,
        applicationId: z.string().describe("The application to move."),
        toStageId: z
          .string()
          .describe("The destination stage id (from jobDetail)."),
        candidateName: z
          .string()
          .describe("The candidate's full name (for the confirmation card)."),
        fromStageName: z
          .string()
          .describe("The candidate's current stage name (for the card)."),
        toStageName: z
          .string()
          .describe("The destination stage name (for the card)."),
      }),
    }),

    rejectCandidate: tool({
      strict: true,
      description:
        "Propose rejecting a candidate's application. WRITE action , requires user confirmation. Only propose when the user clearly asks to reject someone. Resolve applicationId first. Rejecting records a reason and may email the candidate (cannot be unsent): set sendEmail from what the user asked, and when they did not say, use false. The confirmation card shows the reason and whether the email is sent.",
      inputSchema: z.object({
        summary,
        applicationId: z.string().describe("The application to reject."),
        reasonCode: z
          .string()
          .nullable()
          .describe(
            "Rejection reason code: not_enough_experience, skills_mismatch, salary_expectations, location_visa, position_filled, withdrew_interest, other, or a workspace custom code the user named. Null means other.",
          ),
        note: z
          .string()
          .nullable()
          .describe("Optional internal note about the decision, never shown to the candidate."),
        sendEmail: z
          .boolean()
          .describe(
            "true = email the candidate the rejection now; false = reject without emailing.",
          ),
      }),
    }),

    createTask: tool({
      strict: true,
      description:
        "Propose creating a task/to-do. WRITE action , requires user confirmation. Defaults the owner to the current user. Optionally link it to a candidate, application, or job.",
      inputSchema: z.object({
        summary,
        title: z.string().describe("Task title."),
        description: z.string().nullable().describe("Optional detail."),
        priority: z
          .enum(["low", "medium", "high", "urgent"])
          .describe("Task priority."),
        dueDate: z
          .string()
          .nullable()
          .describe("Optional due date as an ISO date string (YYYY-MM-DD)."),
        candidateId: z
          .string()
          .nullable()
          .describe("Optional linked candidate id."),
        applicationId: z
          .string()
          .nullable()
          .describe("Optional linked application id."),
        jobId: z.string().nullable().describe("Optional linked job id."),
      }),
    }),

    updateTask: tool({
      strict: true,
      description:
        "Propose updating one existing task: change status (e.g. mark completed), title, priority, due date, or owner. WRITE action — requires user confirmation. Resolve the taskId via listTasks or listMyTasks first. For 'complete all my tasks', use completeMyOpenTasks instead; never pass a paginated list of ids here.",
      inputSchema: z.object({
        summary,
        taskId: z
          .string()
          .nullable()
          .describe("The single task id to update, or null when unavailable."),
        status: z
          .enum(["pending", "in_progress", "completed", "canceled"])
          .nullable()
          .describe("New status, or null to leave unchanged."),
        title: z
          .string()
          .nullable()
          .describe("New title, or null to leave unchanged."),
        priority: z
          .enum(["low", "medium", "high", "urgent"])
          .nullable()
          .describe("New priority, or null to leave unchanged."),
        dueDate: z
          .string()
          .nullable()
          .describe(
            "New due date as an ISO date string (YYYY-MM-DD), or null to leave unchanged.",
          ),
        clearDueDate: z
          .boolean()
          .describe("True to remove the due date; otherwise false."),
        ownerId: z
          .string()
          .nullable()
          .describe("New owner id, or null to leave unchanged."),
      }),
    }),

    completeMyOpenTasks: tool({
      strict: true,
      description:
        "Propose completing EVERY currently open task owned by the signed-in user. WRITE action — requires user confirmation. Use this, and only this, for 'complete all my tasks' or 'mark all my to-dos done'. It is server-scoped to the current user and completes the full set atomically; do not call listTasks or pass task ids first.",
      inputSchema: z.object({
        summary: summary.describe(
          "Clearly state that every currently open task assigned to the user will be completed.",
        ),
      }),
    }),

    createJob: tool({
      strict: true,
      description:
        "Propose creating a new job as a DRAFT. WRITE action , requires user confirmation. First call generateJobDraft so the copy reflects the workspace's company identity and values, then pass that structured draft here. Never publish automatically.",
      inputSchema: z.object({
        summary,
        title: z.string().describe("Job title."),
        jobSummary: z.string().describe("The generated job summary paragraph."),
        sections: z
          .array(
            z.object({
              title: z.string().describe("Section heading."),
              bullets: z
                .array(z.string())
                .describe("Concise bullets for this section."),
            }),
          )
          .describe("The sections returned by generateJobDraft."),
        department: z.string().nullable().describe("Department, or null."),
        location: z.string().nullable().describe("Location, or null."),
        employmentType: z
          .enum(["full_time", "part_time", "contract", "internship"])
          .describe("Employment type."),
        workplaceType: z
          .enum(["remote", "hybrid", "onsite"])
          .describe("Workplace type."),
        experienceLevel: z
          .string()
          .nullable()
          .describe("Experience level, or null."),
        keywords: z.array(z.string()).describe("Relevant role keywords."),
      }),
    }),

    addCandidateNote: tool({
      strict: true,
      description:
        "Propose adding a note to a candidate's profile. WRITE action , requires user confirmation. Resolve candidateId first.",
      inputSchema: z.object({
        summary,
        candidateId: z.string().describe("The candidate id."),
        body: z.string().describe("The note text."),
      }),
    }),

    addCandidateTag: tool({
      strict: true,
      description:
        "Propose adding a tag/label to a candidate. WRITE action , requires user confirmation. Resolve candidateId first.",
      inputSchema: z.object({
        summary,
        candidateId: z.string().describe("The candidate id."),
        label: z.string().describe("The tag label."),
      }),
    }),

    createOffer: tool({
      strict: true,
      description:
        "Propose drafting an offer for a candidate's application. WRITE action , requires user confirmation. Creates a DRAFT (does not send). Only for an active application at an Offer stage (move it there first) without a draft or sent offer. Resolve applicationId first; read salary context from the job if helpful.",
      inputSchema: z.object({
        summary,
        applicationId: z
          .string()
          .describe("The application to make an offer on."),
        title: z.string().describe("Job title / offer title."),
        salaryAmount: z
          .number()
          .nullable()
          .describe("Base salary number, or null."),
        currency: z
          .string()
          .nullable()
          .describe("Currency code e.g. USD, or null."),
        salaryPeriod: z
          .enum(["annual", "monthly"])
          .nullable()
          .describe("Salary period, or null."),
        equity: z.string().nullable().describe("Equity description, or null."),
        startDate: z
          .string()
          .nullable()
          .describe("ISO date (YYYY-MM-DD), or null."),
        expiresAt: z
          .string()
          .nullable()
          .describe("ISO date the offer expires, or null."),
        notes: z.string().nullable().describe("Internal notes, or null."),
      }),
    }),

    sendOffer: tool({
      strict: true,
      description:
        "Propose sending a drafted offer to the candidate. WRITE action , requires user confirmation. The offer must already exist (createOffer first). Resolve offerId via listCandidateOffers.",
      inputSchema: z.object({
        summary,
        offerId: z.string().describe("The draft offer to send."),
      }),
    }),

    decideOffer: tool({
      strict: true,
      description:
        "Propose recording a candidate's decision on a sent offer (accepted or declined). WRITE action , requires user confirmation. Resolve offerId via listCandidateOffers.",
      inputSchema: z.object({
        summary,
        offerId: z.string().describe("The offer."),
        decision: z
          .enum(["accepted", "declined"])
          .describe("The candidate's decision."),
      }),
    }),

    scheduleInterview: tool({
      strict: true,
      description:
        "Propose scheduling an interview. WRITE action , requires user confirmation. Resolve candidateId first, then use the candidate's only active application automatically when the user says 'the role they were recruited for'. Ask only when there are multiple active applications. Preserve an explicit title and meeting link. If the user supplied a URL, location MUST contain that exact URL and meetingProvider MUST be external; never replace it or set it to null. interviewerId is optional (null = unassigned). Set sendEmail true for the standard interview invitation; set it false when the user also requested a separate custom-purpose email, so the candidate does not receive duplicate emails.",
      inputSchema: z.object({
        summary,
        candidateId: z.string().describe("The candidate id."),
        applicationId: z
          .string()
          .describe("The application this interview is for."),
        type: z
          .enum(["screening", "culture_fit", "technical", "onsite", "final"])
          .describe("Interview type."),
        mode: z.enum(["video", "phone", "onsite"]).describe("Interview mode."),
        scheduledAt: z
          .string()
          .describe(
            "Local datetime string (YYYY-MM-DDTHH:mm) or ISO timestamp.",
          ),
        timeZone: z
          .string()
          .nullable()
          .describe(
            "IANA timezone for a candidate-local time, e.g. America/Santiago, or null when the timestamp already includes an offset.",
          ),
        durationMins: z.number().describe("Duration in minutes (5–480)."),
        interviewerId: z
          .string()
          .nullable()
          .describe("Interviewer user id, or null."),
        title: z
          .string()
          .nullable()
          .describe("Human interview title, or null."),
        location: z
          .string()
          .describe(
            "Meeting URL or physical location. Copy an explicit URL exactly; use an empty string only when no location was provided.",
          ),
        notes: z
          .string()
          .nullable()
          .describe("Optional interview notes, or null."),
        meetingProvider: z
          .enum(["auto", "google_meet", "zoom", "teams", "jitsi", "external"])
          .describe(
            "Video provider preference. Use external when the user supplied a meeting URL.",
          ),
        sendEmail: z
          .boolean()
          .describe(
            "Send the standard interview invitation email as part of scheduling. Use false when a separate custom email will be sent.",
          ),
      }),
    }),

    addToTalentPool: tool({
      strict: true,
      description:
        "Propose adding a candidate to the talent pool (kept warm for future roles). WRITE action , requires user confirmation. Resolve candidateId first.",
      inputSchema: z.object({
        summary,
        candidateId: z.string().describe("The candidate id."),
        source: z
          .enum(["applied", "imported", "sourced", "referred"])
          .nullable()
          .describe("How the candidate was sourced, or null."),
        reason: z
          .string()
          .nullable()
          .describe("Why they're being pooled, or null."),
      }),
    }),

    assignFromPoolToJob: tool({
      strict: true,
      description:
        "Propose assigning a talent-pool candidate to a specific job (creates an application). WRITE action , requires user confirmation. Resolve candidateId + jobId first.",
      inputSchema: z.object({
        summary,
        candidateId: z.string().describe("The pooled candidate id."),
        jobId: z.string().describe("The job to assign them to."),
      }),
    }),

    createScorecard: tool({
      strict: true,
      description:
        "Propose adding a scorecard (team evaluation) for a candidate. WRITE action , requires user confirmation. Resolve candidateId first.",
      inputSchema: z.object({
        summary,
        candidateId: z.string().describe("The candidate id."),
        rating: z.enum(["strong", "mixed", "weak"]).describe("Overall rating."),
        comment: z.string().nullable().describe("Evaluation comment, or null."),
        stageName: z
          .string()
          .nullable()
          .describe("Stage being evaluated, or null."),
      }),
    }),

    sendCandidateEmail: tool({
      strict: true,
      description:
        "Propose sending an email to a candidate. WRITE action , requires user confirmation. Resolve candidateId + the candidate's email first (candidateProfile). If the user supplied the purpose or wording, preserve it faithfully; do not ask for availability unless the user explicitly asked for availability.",
      inputSchema: z.object({
        summary,
        candidateId: z.string().describe("The candidate id."),
        toEmail: z.string().describe("The recipient email."),
        subject: z.string().describe("Email subject."),
        body: z.string().describe("Email body (plain text)."),
      }),
    }),

    generateCandidateScore: tool({
      strict: true,
      description:
        "Propose generating or regenerating the AI evaluation for one application. WRITE action — requires user confirmation because it persists a candidate evaluation and sends candidate data to the configured AI provider.",
      inputSchema: z.object({
        summary,
        applicationId: z.string().describe("The application to evaluate."),
        candidateName: z
          .string()
          .describe("The candidate name for the confirmation card."),
        jobTitle: z
          .string()
          .describe("The role title for the confirmation card."),
      }),
    }),

    bulkScoreJob: tool({
      strict: true,
      description:
        "Propose generating AI evaluations for all currently unscored active applicants of one job. WRITE action — requires user confirmation because it persists multiple candidate evaluations and sends candidate data to the configured AI provider.",
      inputSchema: z.object({
        summary,
        jobId: z
          .string()
          .describe("The job whose applicants will be evaluated."),
        jobTitle: z
          .string()
          .describe("The role title for the confirmation card."),
      }),
    }),

    applyAutomationProposal: tool({
      strict: true,
      description:
        "Apply one already prepared Harly automation proposal to its draft. WRITE action — requires user confirmation. This creates or updates a draft only; it never publishes the automation or runs its actions. Use only a proposalId returned by prepareAutomationPlan or prepareAutomationPatch.",
      inputSchema: z.object({
        summary,
        proposalId: z.string().uuid().describe("Prepared automation proposal id."),
      }),
    }),

    retryAutomationRun: tool({
      strict: true,
      description:
        "Retry one failed Harly automation run from its retryable failed step. WRITE action — requires user confirmation; it never repeats a non-retryable provider action.",
      inputSchema: z.object({
        summary,
        runId: z.string().uuid().describe("The failed automation run id."),
      }),
    }),

    reconcileAutomationRun: tool({
      strict: true,
      description:
        "Resolve one uncertain automation action with an operator decision and optional provider reference/output. WRITE action — requires user confirmation and resumes the run only after the fenced server-side reconciliation succeeds.",
      inputSchema: z.object({
        summary,
        runId: z.string().uuid().describe("The uncertain automation run id."),
        nodeId: z.string().min(1).max(80).describe("The uncertain node id."),
        decision: z.enum(["succeeded", "failed"]),
        note: z.string().trim().min(3).max(1000),
        providerRef: z
          .string()
          .trim()
          .max(300)
          .nullable()
          .describe("Provider reference, or null when reconciling without one."),
        outputJson: z
          .string()
          .max(64000)
          .nullable()
          .describe("JSON output payload, or null."),
      }),
    }),

    replayAutomationRun: tool({
      strict: true,
      description:
        "Replay one published automation run from a selected executable graph step using the immutable version and frozen context. WRITE action — requires user confirmation.",
      inputSchema: z.object({
        summary,
        runId: z.string().uuid().describe("The source automation run id."),
        stepIndex: z.number().int().min(0).describe("The executable graph node index to replay."),
      }),
    }),
  };

  if (!permissions) return tools;
  const filtered: Record<string, unknown> = {};
  for (const [name, toolDef] of Object.entries(tools)) {
    if (isToolAllowed(name, permissions)) {
      filtered[name] = toolDef;
    }
  }
  return filtered as typeof tools;
}
