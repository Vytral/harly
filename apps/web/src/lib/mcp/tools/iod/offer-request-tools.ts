import "server-only";

import { z } from "zod";

import { offerRequestApiError, serializeOfferRequest } from "@/features/candidate-requests/api";
import { OFFER_REQUEST_ANSWER_MAX_LENGTH, OFFER_REQUEST_STATUSES } from "@/features/candidate-requests/shared";

import { defineMcpTool } from "../../types";
import { failWith } from "./common";

/** Loaded when a tool runs: the registry is imported where the offer services are not. */
async function staff() {
  const [requests, search] = await Promise.all([
    import("@/features/candidate-requests/staff"),
    import("@/features/search/workspace-search"),
  ]);
  return { ...requests, actor: await search.resolveSearchActor() };
}

export const offerRequestTools = [
  defineMcpTool({
    name: "candidate_requests_list",
    title: "List candidate offer requests",
    description:
      "What candidates asked about their offers from the portal (only jobs the user can access), newest first: more time (deadline_extension, with requestedDay), a question (offer_counter) or that they want to accept an offer without electronic signature (offer_accept_intent). note and typedName are the candidate's own words. Filter by status; open ones wait for an answer.",
    group: "offers",
    scope: "offers:read",
    permission: "offers:manage",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    input: z.object({
      status: z.enum(OFFER_REQUEST_STATUSES).optional().describe("Only requests in this status."),
      offerId: z.string().uuid().optional().describe("Only this offer's requests (offers_list)."),
      candidateId: z.string().uuid().optional().describe("Only this candidate's requests (candidates_search)."),
      limit: z.number().int().min(1).max(100).default(25).describe("Max rows (default 25, max 100)."),
    }),
    async run(input) {
      const { listOfferRequests, actor } = await staff();
      const rows = await listOfferRequests(actor, input);
      return { requests: rows.map(serializeOfferRequest) };
    },
  }),

  defineMcpTool({
    name: "candidate_requests_decide",
    title: "Answer a candidate offer request",
    description:
      "Answer a request from candidate_requests_list, once. approve: grants the new respond-by date (day, or the proposed one), replies to a question (message required) or confirms an intent to accept, which records the offer as accepted, hires the candidate and needs offers:decide. decline: refuses with a message. The candidate reads message in the portal and by email, so write it for them and only send what the user asked for.",
    group: "offers",
    scope: "offers:write",
    permission: "offers:manage",
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    input: z.object({
      requestId: z.string().uuid().describe("Request id from candidate_requests_list (status open)."),
      decision: z.enum(["approve", "decline"]).describe("approve grants, replies or confirms; decline refuses."),
      message: z.string().max(OFFER_REQUEST_ANSWER_MAX_LENGTH).optional().describe("Message to the candidate."),
      day: z.iso.date().optional().describe("New respond-by day (yyyy-mm-dd) when granting more time."),
    }),
    async run({ requestId, ...input }) {
      const { answerOfferRequest, actor } = await staff();
      const result = await answerOfferRequest(actor, { id: requestId, ...input });
      if (!result.ok) failWith(offerRequestApiError(result.reason, result.code).message, "The request could not be answered.");
      return serializeOfferRequest(result.request);
    },
  }),
];
