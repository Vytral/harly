import { defineTrigger } from "../define";

export default defineTrigger({
  id: "scorecard.submitted",
  tone: "interview",
  provides: ["candidate"],
  mayProvide: ["application", "job"],
});
