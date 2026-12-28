import { defineTrigger } from "../define";
import { timeSample } from "../support/time-sample";

export default defineTrigger({
  id: "offer.expiring",
  raised: "after-run",
  tone: "outcome",
  provides: ["application", "candidate", "job"],
  schedule: { direction: "before", units: ["hours", "days"], defaultThreshold: "2d" },
  sample: timeSample("offer"),
});
