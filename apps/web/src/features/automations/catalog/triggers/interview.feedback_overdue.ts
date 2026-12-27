import { defineTrigger } from "../define";
import { timeSample } from "../support/time-sample";

export default defineTrigger({
  id: "interview.feedback_overdue",
  tone: "interview",
  provides: ["application", "candidate", "job"],
  mayProvide: ["interview"],
  schedule: { direction: "after", units: ["hours", "days"], defaultThreshold: "0h", allowZero: true },
  sample: timeSample(),
});
