/** Precision and recall for `met` on the labelled pairs, per layer. */
import { checkSupport, type SupportCheck } from "@/lib/evaluation/support";

import { CASE_CRITERIA, type SupportCase } from "./support-cases";

export function ruleOutcome([, , ref, quote, material]: SupportCase): SupportCheck {
  // A material of the form "question?\nanswer" is an application answer.
  const [question, answer] = material?.includes("?\n") ? material.split("\n") : [undefined, material];
  return checkSupport({
    criterion: { type: "skill", ...CASE_CRITERIA[ref] },
    claim: "met",
    quote,
    source: question ? "application_answer" : "resume",
    question,
    sourceText: answer ?? quote,
    referenceDate: "2026-01-15",
  });
}

export type Layer = {
  keptMet: number;
  precision: number;
  recall: number;
  /** Unsupported quotes that stayed `met`. */
  wronglyKept: number;
  /** Supported quotes that did not stay `met`. */
  wronglyRejected: number;
};

export function measure(cases: readonly SupportCase[]) {
  const rows = cases.map((c) => ({ truth: c[1] === "supported", outcome: ruleOutcome(c).outcome }));
  const positives = rows.filter((row) => row.truth).length;
  const layer = (kept: (row: (typeof rows)[number]) => boolean): Layer => {
    const met = rows.filter(kept);
    const right = met.filter((row) => row.truth).length;
    return {
      keptMet: met.length,
      precision: Math.round((right / met.length) * 1000) / 10,
      recall: Math.round((right / positives) * 1000) / 10,
      wronglyKept: met.length - right,
      wronglyRejected: positives - right,
    };
  };
  return {
    positives,
    negatives: rows.length - positives,
    toSecondCheck: rows.filter((row) => row.outcome === "unverifiable").length,
    /** Before this check: any quote found in the material keeps its status. */
    existenceOnly: layer(() => true),
    /** Rules, no second check: what they cannot settle is rejected. */
    rulesOnly: layer((row) => row.outcome === "supported"),
    /** Upper bound: a second check that never errs. Not a measurement of a model. */
    perfectSecondCheck: layer(
      (row) => row.outcome === "supported" || (row.outcome === "unverifiable" && row.truth),
    ),
    /** Lower bound: a second check that agrees with everything it is asked. */
    agreeableSecondCheck: layer((row) => row.outcome === "supported" || row.outcome === "unverifiable"),
  };
}
