import { defineTrigger } from "../define";
import { timeSample } from "../support/time-sample";

export default defineTrigger({
  id: "interview.starting_soon",
  raised: "after-run",
  tone: "interview",
  provides: ["application", "candidate", "interview", "job"],
  schedule: { direction: "before", units: ["hours", "days"], defaultThreshold: "24h" },
  sample: timeSample("interview"),
});
