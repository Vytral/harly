import { defineTrigger } from "../define";
import { timeSample } from "../support/time-sample";

export default defineTrigger({
  id: "application.age_reached",
  raised: "after-run",
  tone: "apply",
  provides: ["application", "candidate", "job"],
  schedule: { direction: "after", units: ["days"], defaultThreshold: "30d" },
  sample: timeSample(),
});
