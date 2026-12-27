import { defineTrigger } from "../define";

export default defineTrigger({
  id: "application.hired",
  tone: "outcome",
  provides: ["application", "candidate", "job"],
});
