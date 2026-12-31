import { defineTrigger } from "../define";

export default defineTrigger({
  id: "candidate.created",
  raised: "during-run",
  tone: "candidate",
  provides: ["candidate"],
});
