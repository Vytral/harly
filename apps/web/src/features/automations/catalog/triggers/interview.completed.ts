import { defineTrigger } from "../define";

export default defineTrigger({
  id: "interview.completed",
  raised: "by-person",
  tone: "interview",
  provides: ["interview", "application", "candidate", "job"],
});
