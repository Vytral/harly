import { defineTrigger } from "../define";
import { jobSample } from "../support/trigger-samples";

export default defineTrigger({
  id: "job.closed",
  raised: "during-run",
  tone: "job",
  provides: ["job"],
  noSelfTrigger: true,
  sample: jobSample("closed", { previousStatus: "open", reason: "filled" }),
});
