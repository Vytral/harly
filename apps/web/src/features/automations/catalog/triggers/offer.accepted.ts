import { defineTrigger } from "../define";

export default defineTrigger({
  id: "offer.accepted",
  raised: "by-person",
  tone: "outcome",
  provides: ["application", "candidate", "job"],
});
