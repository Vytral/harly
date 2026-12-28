import { defineTrigger } from "../define";
import { interviewSample } from "../support/trigger-samples";

export default defineTrigger({
  id: "interview.no_show",
  raised: "by-person",
  tone: "interview",
  provides: ["interview", "application", "candidate", "job"],
  noSelfTrigger: true,
  sample: interviewSample("no_show"),
});
