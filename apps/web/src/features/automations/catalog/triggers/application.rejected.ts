import { defineTrigger } from "../define";

export default defineTrigger({
  id: "application.rejected",
  tone: "outcome",
  provides: ["application", "candidate", "job"],
});
