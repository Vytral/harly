import { defineTrigger } from "../define";
import { timeSample } from "../support/time-sample";

export default defineTrigger({
  id: "interview.time_passed",
  raised: "after-run",
  tone: "interview",
  provides: ["application", "candidate", "interview", "job"],
  schedule: { direction: "after", units: ["hours", "days"], defaultThreshold: "2h", allowZero: true },
  sample: timeSample("interview"),
});
