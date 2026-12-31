import { defineTrigger } from "../define";

export default defineTrigger({
  id: "candidate.updated",
  raised: "during-run",
  tone: "candidate",
  provides: ["candidate"],
});
