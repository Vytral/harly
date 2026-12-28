import { defineTrigger } from "../define";

export default defineTrigger({
  id: "scorecard.submitted",
  raised: "by-person",
  tone: "interview",
  provides: ["candidate"],
  mayProvide: ["application", "job"],
});
