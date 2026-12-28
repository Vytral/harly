import type { EvaluationDetail } from "./view";

const MAX_QUOTE = 200;

/**
 * The verdicts of one evaluation as the assistant and MCP tools return them:
 * what the evidence view shows, with a person's review over the automatic
 * verdict. `loadEvaluationDetails` has already left out what the reader may not
 * see; quotes are text written by the candidate.
 */
export function assistantVerdicts(detail: EvaluationDetail | undefined) {
  if (!detail?.criteria.length) return {};
  return {
    criteriaVersion: detail.version,
    verdicts: detail.criteria.map((criterion) => ({
      criterion: criterion.label,
      verdict: criterion.status,
      ...(criterion.required ? { mustHave: true } : {}),
      ...(criterion.private ? { private: true } : {}),
      ...(criterion.quote ? { quote: criterion.quote.slice(0, MAX_QUOTE) } : {}),
      ...(criterion.reviews[0]
        ? { reviewedBy: criterion.reviews[0].reviewerName, automaticVerdict: criterion.machineStatus }
        : {}),
    })),
  };
}
