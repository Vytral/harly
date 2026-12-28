import { defineTrigger } from "../define";

export default defineTrigger({
  id: "interview.canceled",
  raised: "after-run",
  tone: "interview",
  provides: ["interview", "application", "candidate", "job"],
});
