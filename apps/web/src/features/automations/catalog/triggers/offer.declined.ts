import { defineTrigger } from "../define";

export default defineTrigger({
  id: "offer.declined",
  raised: "after-run",
  tone: "outcome",
  provides: ["application", "candidate", "job"],
});
