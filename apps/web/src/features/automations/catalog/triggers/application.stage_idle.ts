import { defineTrigger } from "../define";
import { timeSample } from "../support/time-sample";

export default defineTrigger({
  id: "application.stage_idle",
  raised: "after-run",
  tone: "stage",
  provides: ["application", "candidate", "job"],
  schedule: { direction: "after", units: ["hours", "days"], defaultThreshold: "5d", stage: true },
  sample: timeSample(),
});
