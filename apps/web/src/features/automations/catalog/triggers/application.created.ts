import { defineTrigger } from "../define";

export default defineTrigger({
  id: "application.created",
  raised: "during-run",
  tone: "apply",
  provides: ["application", "candidate", "job"],
});
