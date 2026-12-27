import { defineTrigger } from "../define";
import { jobSample } from "../support/trigger-samples";

export default defineTrigger({
  id: "job.updated",
  tone: "job",
  provides: ["job"],
  noSelfTrigger: true,
  sample: jobSample("open", { change: "edited" }),
});
