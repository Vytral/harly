import { defineTrigger } from "../define";
import { messageSample } from "../support/trigger-samples";

export default defineTrigger({
  id: "candidate.message_received",
  raised: "after-run",
  tone: "candidate",
  provides: ["candidate"],
  noSelfTrigger: true,
  sample: messageSample,
});
