import { defineTrigger } from "../define";

export default defineTrigger({
  id: "application.hired",
  raised: "during-run",
  tone: "outcome",
  provides: ["application", "candidate", "job"],
});
