import "server-only";

import { and, eq, inArray, isNull, or } from "drizzle-orm";

import {
  applications,
  automationAiProposals,
  db,
  evaluationCriteria,
  evaluationRubrics,
  interviews,
  jobs,
  mailThreads,
  offers,
} from "@harly/db";

/**
 * The guard on text an assistant wrote that is about to reach a candidate. An
 * assistant may read private criteria (for a member who may), so what it then
 * sends is searched for them. People writing their own messages are not checked.
 *
 * It finds wording copied from a criterion, not a paraphrase of it.
 */

/** Chat and MCP tools whose free text a candidate reads, with the input fields they never see. */
const OUTBOUND_TOOLS: Record<string, readonly string[]> = {
  // Harly AI
  sendCandidateEmail: [],
  createOffer: [],
  scheduleInterview: ["notes"],
  createJob: [],
  applyAutomationProposal: [],
  // MCP
  messages_send_email: [],
  messages_send_bulk_email: [],
  messages_reply_thread: [],
  messages_create_template: [],
  messages_update_template: [],
  offers_create: [],
  offers_update: [],
  interviews_schedule: ["notes"],
  interviews_update: ["notes"],
  interviews_reschedule: ["notes"],
  interviews_cancel: ["notes"],
  jobs_create: [],
  jobs_update: [],
  jobs_update_application_form: [],
  documents_request_from_candidate: [],
  documents_send_for_signature: [],
  automations_apply_proposal: [],
};

/** Automation steps whose text a candidate reads. */
const CANDIDATE_ACTIONS = new Set([
  "send_email",
  "send_booking_link",
  "request_documents",
  "send_document_for_signature",
  "schedule_interview",
  "send_offer",
  "create_offer",
]);

export const PRIVATE_TEXT_REFUSAL =
  "This text repeats a private scoring criterion or its guidance, which candidates must never see. Nothing was sent or saved. Rewrite it without that wording.";

function plain(value: string): string {
  const words = value
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}+#]+/gu, " ")
    .trim();
  return ` ${words} `;
}

function strings(value: unknown, skip: readonly string[] = []): string[] {
  if (typeof value === "string") return [value];
  if (!value || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, entry]) => (skip.includes(key) ? [] : strings(entry, skip)));
}

const ids = (...values: unknown[]) =>
  values.flat().filter((value): value is string => typeof value === "string" && value.length > 0);

const uuids = (...values: unknown[]) =>
  ids(...values).filter((value) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value));

/** The jobs the text is about, or null when nothing in the input says. */
async function jobsOf(workspaceId: string, input: Record<string, unknown>): Promise<string[] | null> {
  const found = new Set<string>(uuids(input.jobId));
  const [thread] = uuids(input.threadId).length
    ? await db
        .select({ candidateId: mailThreads.candidateId })
        .from(mailThreads)
        .where(and(eq(mailThreads.workspaceId, workspaceId), eq(mailThreads.id, uuids(input.threadId)[0]!)))
    : [];
  const candidateIds = uuids(input.candidateId, input.candidateIds, thread?.candidateId);
  const applicationIds = uuids(input.applicationId, input.applicationIds);
  if (candidateIds.length + applicationIds.length > 0) {
    const rows = await db
      .select({ jobId: applications.jobId })
      .from(applications)
      .where(
        and(
          eq(applications.workspaceId, workspaceId),
          or(
            inArray(applications.candidateId, candidateIds),
            inArray(applications.id, applicationIds),
          ),
        ),
      );
    for (const row of rows) found.add(row.jobId);
  }
  for (const [table, value] of [
    [offers, input.offerId],
    [interviews, input.interviewId],
  ] as const) {
    const wanted = uuids(value);
    if (wanted.length === 0) continue;
    const rows = await db
      .select({ jobId: table.jobId })
      .from(table)
      .where(and(eq(table.workspaceId, workspaceId), inArray(table.id, wanted)));
    for (const row of rows) found.add(row.jobId);
  }
  return found.size > 0 ? [...found] : null;
}

/** The candidate-visible wording of a prepared automation. */
async function proposalTexts(workspaceId: string, proposalId: unknown): Promise<string[]> {
  const [id] = uuids(proposalId);
  if (!id) return [];
  const [row] = await db
    .select({ graph: automationAiProposals.graph })
    .from(automationAiProposals)
    .where(and(eq(automationAiProposals.workspaceId, workspaceId), eq(automationAiProposals.id, id)));
  const nodes = (row?.graph as { nodes?: Array<Record<string, unknown>> } | undefined)?.nodes ?? [];
  return nodes.flatMap((node) =>
    typeof node.actionType === "string" && CANDIDATE_ACTIONS.has(node.actionType)
      ? strings(node.input)
      : [],
  );
}

/**
 * A test for whether text repeats a private criterion (label, synonym, key,
 * anchor) or any criterion's private guidance. With `jobIds` null the whole
 * workspace is searched, and single words are left alone: one job's private
 * skill is another job's ordinary vocabulary.
 */
export async function privateTextMatcher(
  workspaceId: string,
  jobIds: string[] | null,
): Promise<(...texts: string[]) => boolean> {
  const rows = await db
    .select({
      isPrivate: evaluationCriteria.isPrivate,
      label: evaluationCriteria.label,
      aliases: evaluationCriteria.aliases,
      key: evaluationCriteria.key,
      anchors: evaluationCriteria.anchors,
      description: evaluationCriteria.description,
      jobTitle: jobs.title,
      jobDescription: jobs.description,
      jobRequirements: jobs.requirements,
    })
    .from(evaluationCriteria)
    .innerJoin(evaluationRubrics, eq(evaluationRubrics.id, evaluationCriteria.rubricId))
    .innerJoin(jobs, eq(jobs.id, evaluationRubrics.jobId))
    .where(
      and(
        eq(evaluationRubrics.workspaceId, workspaceId),
        jobIds ? inArray(evaluationRubrics.jobId, jobIds) : isNull(jobs.deletedAt),
      ),
    );
  const secrets = rows.flatMap((row) => {
    // What the posting already says is not a secret.
    const posting = plain([row.jobTitle, row.jobDescription, row.jobRequirements ?? ""].join("\n"));
    const named = row.isPrivate
      ? [
          row.label,
          ...strings(row.aliases),
          ...strings(row.anchors),
          row.key.startsWith("private-") ? row.key : "",
        ]
      : [];
    const guidance = row.description ? [row.description, ...row.description.split(/[.!?;\n]+/)] : [];
    const terms = [
      ...named.map((term) => ({ term: plain(term), words: 1 })),
      ...guidance.map((term) => ({ term: plain(term), words: 4 })),
    ];
    return terms
      .filter(({ term, words }) => {
        const count = term.trim().split(" ").length;
        return (
          term.trim().length >= 3 && count >= Math.max(words, jobIds ? 1 : 2) && !posting.includes(term)
        );
      })
      .map(({ term }) => term);
  });
  return (...texts) => {
    const haystack = texts.map(plain).join("|");
    return secrets.some((term) => haystack.includes(term));
  };
}

async function repeatsPrivateText(
  workspaceId: string,
  jobIds: string[] | null,
  texts: string[],
): Promise<boolean> {
  return texts.length > 0 && (await privateTextMatcher(workspaceId, jobIds))(...texts);
}

/** False for tools a candidate never reads. */
export async function toolRepeatsPrivateText(
  workspaceId: string,
  tool: string,
  input: unknown,
): Promise<boolean> {
  const skip = OUTBOUND_TOOLS[tool];
  if (!skip || !input || typeof input !== "object") return false;
  const fields = input as Record<string, unknown>;
  if (fields.proposalId) {
    return repeatsPrivateText(workspaceId, null, await proposalTexts(workspaceId, fields.proposalId));
  }
  return repeatsPrivateText(workspaceId, await jobsOf(workspaceId, fields), strings(fields, skip));
}
