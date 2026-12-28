import { defineTrigger } from "../define";

export default defineTrigger({
  id: "offer.accepted",
  raised: "after-run",
  tone: "outcome",
  provides: ["application", "candidate", "job"],
});
