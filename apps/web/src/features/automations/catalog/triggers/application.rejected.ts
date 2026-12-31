import { defineTrigger } from "../define";

export default defineTrigger({
  id: "application.rejected",
  raised: "during-run",
  tone: "outcome",
  provides: ["application", "candidate", "job"],
});
