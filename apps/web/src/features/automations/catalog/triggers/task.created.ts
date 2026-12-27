import { defineTrigger } from "../define";
import { identityOf, taskContext, taskSample } from "../support/trigger-samples";

/** A task may be linked to nothing, so no record is guaranteed. */
export default defineTrigger({
  id: "task.created",
  tone: "outcome",
  provides: [],
  noSelfTrigger: true,
  context: taskContext,
  identity: identityOf("task"),
  sample: taskSample,
});
