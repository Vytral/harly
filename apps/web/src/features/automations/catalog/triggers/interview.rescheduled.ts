import { defineTrigger } from "../define";

export default defineTrigger({
  id: "interview.rescheduled",
  raised: "by-person",
  tone: "interview",
  provides: ["interview", "application", "candidate", "job"],
});
