import { defineTrigger } from "../define";
import { taskDueSample } from "../support/trigger-samples";

export default defineTrigger({
  id: "task.due",
  tone: "candidate",
  provides: ["candidate", "application"],
  noSelfTrigger: true,
  sample: taskDueSample,
});
