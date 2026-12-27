import { defineTrigger } from "../define";

export default defineTrigger({
  id: "interview.canceled",
  tone: "interview",
  provides: ["interview", "application", "candidate", "job"],
});
