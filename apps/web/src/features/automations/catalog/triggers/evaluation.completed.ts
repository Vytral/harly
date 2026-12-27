import { defineTrigger } from "../define";

export default defineTrigger({
  id: "evaluation.completed",
  tone: "outcome",
  provides: ["application", "candidate", "job"],
});
