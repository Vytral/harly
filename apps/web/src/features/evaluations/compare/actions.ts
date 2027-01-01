"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { assertNotDemo } from "@/features/demo/assert-not-demo";
import { createLogger } from "@/lib/logger";

import { recordDecisionAlongside } from "./alongside";
import { recordDecision, type DecisionResult } from "./decisions";
import { DECISION_OUTCOMES, MAX_COMPARED, MAX_RATIONALE_LENGTH } from "./shared";

const log = createLogger("evaluation-compare");

const schema = z.object({
  id: z.uuid(),
  jobId: z.uuid(),
  comparedIds: z.array(z.uuid()).min(1).max(MAX_COMPARED),
  applicationId: z.uuid(),
  outcome: z.enum(DECISION_OUTCOMES),
  rationale: z.string().max(MAX_RATIONALE_LENGTH),
  rejectionReasonCode: z.string().max(80).nullish(),
  digest: z.string().max(100),
});

export async function recordDecisionAction(
  input: z.input<typeof schema>,
): Promise<DecisionResult | { ok: false; reason: "failed" }> {
  assertNotDemo();
  const parsed = schema.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "invalid" };
  try {
    const result = await recordDecision(parsed.data);
    if (result.ok) revalidatePath(`/dashboard/jobs/${parsed.data.jobId}/compare`);
    return result;
  } catch (error) {
    log.error({ error }, "a decision could not be recorded");
    return { ok: false, reason: "failed" };
  }
}

const alongsideSchema = z.object({
  applicationId: z.uuid(),
  outcome: z.enum(["do_not_proceed", "hire"]),
  rationale: z.string().max(MAX_RATIONALE_LENGTH),
  rejectionReasonCode: z.string().max(80).nullish(),
});

export async function recordDecisionAlongsideAction(
  input: z.input<typeof alongsideSchema>,
): Promise<DecisionResult | { ok: false; reason: "failed" }> {
  assertNotDemo();
  const parsed = alongsideSchema.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "invalid" };
  try {
    return await recordDecisionAlongside(parsed.data);
  } catch (error) {
    log.error({ error }, "a decision could not be recorded");
    return { ok: false, reason: "failed" };
  }
}
