import { defineTrigger } from "../define";

export default defineTrigger({
  id: "candidate.updated",
  tone: "candidate",
  provides: ["candidate"],
});
