import { defineTrigger } from "../define";

export default defineTrigger({
  id: "interview.completed",
  tone: "interview",
  provides: ["interview", "application", "candidate", "job"],
});
