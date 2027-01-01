import { defineTrigger } from "../define";

export default defineTrigger({
  id: "application.withdrawn",
  raised: "by-person",
  tone: "outcome",
  provides: ["application", "candidate", "job"],
});
