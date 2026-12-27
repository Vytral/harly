import { defineTrigger } from "../define";

export default defineTrigger({
  id: "candidate.created",
  tone: "candidate",
  provides: ["candidate"],
});
