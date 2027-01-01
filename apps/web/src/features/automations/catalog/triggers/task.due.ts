import { defineTrigger } from "../define";
import { taskDueSample } from "../support/trigger-samples";

export default defineTrigger({
  id: "task.due",
  raised: "after-run",
  tone: "candidate",
  provides: ["candidate", "application"],
  noSelfTrigger: true,
  sample: taskDueSample,
});
