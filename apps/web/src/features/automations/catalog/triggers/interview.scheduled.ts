import { defineTrigger } from "../define";

export default defineTrigger({
  id: "interview.scheduled",
  tone: "interview",
  provides: ["interview", "application", "candidate", "job"],
});
