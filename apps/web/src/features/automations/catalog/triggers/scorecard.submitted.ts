import { defineTrigger } from "../define";

export default defineTrigger({
  id: "scorecard.submitted",
  raised: "after-run",
  tone: "interview",
  provides: ["candidate"],
  mayProvide: ["application", "job"],
});
