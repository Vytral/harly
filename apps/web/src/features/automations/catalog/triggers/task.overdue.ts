import { defineTrigger } from "../define";
import { timeSample } from "../support/time-sample";

export default defineTrigger({
  id: "task.overdue",
  raised: "after-run",
  tone: "job",
  provides: ["application", "candidate", "job"],
  schedule: { direction: "after", units: ["hours", "days"], defaultThreshold: "1d", allowZero: true },
  sample: timeSample("task"),
});
