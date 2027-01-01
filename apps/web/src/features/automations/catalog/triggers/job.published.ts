import { defineTrigger } from "../define";

export default defineTrigger({
  id: "job.published",
  raised: "during-run",
  tone: "job",
  provides: ["job"],
});
