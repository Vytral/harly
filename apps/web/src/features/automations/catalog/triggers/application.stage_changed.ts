import { defineTrigger } from "../define";

export default defineTrigger({
  id: "application.stage_changed",
  raised: "during-run",
  tone: "stage",
  provides: ["application", "candidate", "job"],
});
