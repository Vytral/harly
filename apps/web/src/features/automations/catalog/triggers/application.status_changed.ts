import { defineTrigger } from "../define";

export default defineTrigger({
  id: "application.status_changed",
  raised: "during-run",
  tone: "outcome",
  provides: ["application", "candidate", "job"],
});
