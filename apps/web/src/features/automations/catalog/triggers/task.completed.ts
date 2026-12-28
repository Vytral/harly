import { defineTrigger } from "../define";

export default defineTrigger({
  id: "task.completed",
  raised: "after-run",
  tone: "outcome",
  provides: [],
});
