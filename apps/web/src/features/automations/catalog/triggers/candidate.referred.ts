import { defineTrigger } from "../define";
import { identityOf } from "../support/trigger-samples";

export default defineTrigger({
  id: "candidate.referred",
  raised: "during-run",
  tone: "candidate",
  provides: ["candidate"],
  mayProvide: ["job"],
  noSelfTrigger: true,
  // The payload names its records inside `referral` only.
  async context({ payload }) {
    const referral = (payload.referral ?? {}) as { candidateId?: unknown; jobId?: unknown };
    return {
      payload: {
        ...(typeof referral.candidateId === "string" ? { candidateId: referral.candidateId } : {}),
        ...(typeof referral.jobId === "string" ? { jobId: referral.jobId } : {}),
      },
    };
  },
  identity: identityOf("referral"),
  sample: (records) => ({
    referral: {
      id: "sample-referral",
      candidateId: records.candidateId,
      jobId: records.jobId,
      referredById: records.actorUserId,
      featured: false,
    },
    candidateId: records.candidateId,
    ...(records.jobId ? { jobId: records.jobId } : {}),
  }),
});
