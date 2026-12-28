import { defineTrigger } from "../define";
import { jobSample } from "../support/trigger-samples";

export default defineTrigger({
  id: "job.updated",
  raised: "during-run",
  tone: "job",
  provides: ["job"],
  noSelfTrigger: true,
  sample: jobSample("open", { change: "edited" }),
});
