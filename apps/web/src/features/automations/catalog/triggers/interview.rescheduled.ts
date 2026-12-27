import { defineTrigger } from "../define";

export default defineTrigger({
  id: "interview.rescheduled",
  tone: "interview",
  provides: ["interview", "application", "candidate", "job"],
});
