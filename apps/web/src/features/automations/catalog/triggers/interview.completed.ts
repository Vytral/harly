import { defineTrigger } from "../define";

export default defineTrigger({
  id: "interview.completed",
  raised: "after-run",
  tone: "interview",
  provides: ["interview", "application", "candidate", "job"],
});
