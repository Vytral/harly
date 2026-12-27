import { defineTrigger } from "../define";

export default defineTrigger({
  id: "application.withdrawn",
  tone: "outcome",
  provides: ["application", "candidate", "job"],
});
