import { defineTrigger } from "../define";
import { timeSample } from "../support/time-sample";

export default defineTrigger({
  id: "offer.expiring",
  tone: "outcome",
  provides: ["application", "candidate", "job"],
  schedule: { direction: "before", units: ["hours", "days"], defaultThreshold: "2d" },
  sample: timeSample("offer"),
});
