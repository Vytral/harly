import { defineTrigger } from "../define";

export default defineTrigger({
  id: "application.withdrawn",
  raised: "after-run",
  tone: "outcome",
  provides: ["application", "candidate", "job"],
});
