import { defineTrigger } from "../define";
import { identityOf, taskContext, taskSample } from "../support/trigger-samples";

/** A task may be linked to nothing, so no record is guaranteed. */
export default defineTrigger({
  id: "task.created",
  raised: "during-run",
  tone: "outcome",
  provides: [],
  mayProvide: ["application", "candidate", "job"],
  noSelfTrigger: true,
  context: taskContext,
  identity: identityOf("task"),
  sample: taskSample,
});
