import { defineTrigger } from "../define";

export default defineTrigger({
  id: "interview.scheduled",
  raised: "during-run",
  tone: "interview",
  provides: ["interview", "application", "candidate", "job"],
});
