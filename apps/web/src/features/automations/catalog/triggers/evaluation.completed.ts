import { defineTrigger } from "../define";

export default defineTrigger({
  id: "evaluation.completed",
  raised: "during-run",
  tone: "outcome",
  provides: ["application", "candidate", "job"],
});
